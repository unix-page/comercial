// ==UserScript==
// @name         Robô Lançador de Notas — Bluesoft
// @namespace    https://erp.bluesoft.com.br/
// @version      0.5.46
// @description  CRF: catálogo dinâmico, compradores ignorados persistentes e cache SEFAZ; preserva fluxo e memórias.
// @author       Elias + ChatGPT
// @match        https://erp.bluesoft.com.br/*// ==UserScript==
// @name         Robô Lançador de Notas — Bluesoft
// @namespace    https://erp.bluesoft.com.br/
// @version      0.5.47
// @description  CRF 0.5.47 — itens sem pedido por comprador no relatório, com conferência separada de vínculos incertos.
// @author       Elias + ChatGPT
// @match        https://erp.bluesoft.com.br/*
// @run-at       document-start
// @require      https://www.gstatic.com/firebasejs/10.12.5/firebase-app-compat.js
// @require      https://www.gstatic.com/firebasejs/10.12.5/firebase-auth-compat.js
// @require      https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore-compat.js
// @grant        none
// ==/UserScript==
// Robo_Lancador/Bluesoft_Robo_Lancador_v0.5.47.user.js

(function () {
  'use strict';

  /*
   * ETAPA 2
   *
   * 1. Mantém o mapeamento antigo das notas visíveis com comprador.
   * 2. Também aceita o JSON de chaves do InfraDesk e pesquisa uma chave por vez.
   * 3. No modo JSON "Consultar e lançar", aguarda até 6s pela NF e até 60s
   *    pela extensão do comprador. Se vier "pronto" sem nome, tolera mais 12s.
   *    "Somente consultar" continua rápido: 5s para achar, +1s após achar.
   * 4. Preserva a ordem da fila e abre somente uma janela de lançamento por vez.
   * 5. Reconhece cada tela pelo conteúdo, mesmo quando a URL não muda.
   * 6. Avança pelos dados básicos, frete, pedidos, itens e totais.
   * 7. Tenta uma única vez as saídas disponíveis para conflitos de regra fiscal.
   * 8. Trata a divergência financeira opcional e reconhece o romaneio final.
   * 9. No Romaneio aciona Shift+A; comprova Receber e fecha popup sem depender da extensão.
   * 10. Após a Bluesoft confirmar o Salvar, sincroniza o status “Receber” no Firebase/InfraDesk.
   * 11. A página de histórico aberta manualmente também reconhece Salvar e sincroniza o status no Firebase.
   * 12. Confirmacao exige Receber na grade ou retorno nativo de sucesso (setReturnBuscar + close), com nfKey/operacaoId.
   * 12a. Memória JSON de lançamento exige confirmação; novas verificadas por nfKey são exclusivamente abortos com divergência definitiva.
   * 12b. AutoAbortar (persistente) controla se falhas avançam ou pausam na própria tela. Não há trava por sequência de abortos.
   * 13. Antes de lançar, pula a NF cuja própria linha da consulta já declara Receber.
   *     Para JSON exige confirmação de identidade pela chave ou NF+série+CNPJ.
   * 14. Se um pedido já vinculado deixar itens não encontrados, volta uma vez,
   *     desvincula o(s) pedido(s) identificado(s) e reexecuta a análise da extensão.
   *     Se o problema persistir, aborta/pausa sem repetir a remoção.
   * 15. Pedidos vinculados antes da seleção também entram na mesma correção única.
   *     Depois de passar pela seleção, nunca desfazer o vínculo novamente.
   *
   * A regra de falha já está preparada:
   * - primeira falha: tenta a mesma etapa mais uma vez;
   * - segunda falha: aborta somente a nota atual e segue a fila.
   */

  // Use Ctrl + F e procure por: AJUSTES VISUAIS RÁPIDOS
  const AJUSTES_VISUAIS_RAPIDOS = {
    larguraPainel: 360,
    tamanhoMinimizado: 27,
    distanciaDireita: 12,
    distanciaInferior: 72,
  };

  const VERSAO = '0.5.47';
  const URL_CONSULTA = '/flex/operacao/consultaErrosImportacaoNfe/index.action';
  const URL_RECEBIMENTO = '/flex/comercial/recebimentoMercadorias/prosseguirComRecebimento.action';
  const URL_DIVERGENCIA_FINANCEIRA = '/flex/erp-app/areas/operacao/recebimento/divergencia-financeira/divergencia-financeira.index.jsp';
  const URL_FINAL_PATRIMONIO = '/flex/comercial/recebimentoMercadorias/prosseguirDosItensDePatrimonio.action';
  const URL_STATUS_RECEBIMENTO = '/flex/comercial/statusRecebimentoMercadorias/exibirHistorico.action';

  // =====================================================
  // FIREBASE STATUS RECEBIMENTO
  // Use Ctrl + F e procure por: FIREBASE STATUS RECEBIMENTO
  //
  // Mesmo projeto/coleção usados pela extensão "Comprador na Consulta de NF-e".
  // A gravação usa merge:true para NÃO apagar comprador, chave, produtos etc.
  // =====================================================
  const FIREBASE_STATUS_CONFIG = Object.freeze({
    apiKey: 'AIzaSyBGqqtT6_cK-m3NqePOHgJP-ADYBcXnE6I',
    authDomain: 'compradores-c0537.firebaseapp.com',
    projectId: 'compradores-c0537',
    storageBucket: 'compradores-c0537.firebasestorage.app',
    messagingSenderId: '886343500856',
    appId: '1:886343500856:web:99aa530915f3f61b21d2cd',
  });
  const FIREBASE_STATUS_APP = 'cln-compradores';
  const FIREBASE_STATUS_COLECAO = 'notas';

  // COMPRADORES + DIVERGÊNCIAS PARA WHATSAPP (local, sem escrita no Firebase).
  const CHAVE_CATALOGO_COMPRADORES = 'bs.roboLancadorNotas.compradoresCatalogo.v1';
  const CHAVE_SELECAO_COMPRADORES = 'bs.roboLancadorNotas.compradoresSelecionados.v1';
  const CHAVE_IGNORADOS_COMPRADORES = 'crf:robo:compradoresIgnorados:v1';
  const CHAVE_SETORES_CRF = 'crf:compradores:setores:v1';
  const CHAVE_SEFAZ_CRF = 'cln:sefaz-independente:resultados:v1';
  const TTL_SETORES_CRF = 3600000;
  const TTL_SEFAZ_CRF = 365 * 24 * 3600000;
  const IGNORADOS_PADRAO_CRF = ['REGINALDO S MARTINS'];
  const CHAVE_RELATORIO_DIVERGENCIAS_LEGADO = 'bs.roboLancadorNotas.divergencias.v1';
  const CHAVE_RELATORIO_DIVERGENCIAS = 'bs.roboLancadorNotas.divergencias.v2';
  const TIPOS_DIVERGENCIA = Object.freeze({
    valor: 'Valor divergente',
    valor_bruto: 'Valor bruto divergente',
    preco_unitario: 'Preço unitário divergente',
    sem_saldo: 'Produtos sem saldo',
    saldo_insuficiente: 'Saldo insuficiente',
    sem_pedido_bonificacao: 'Produtos sem pedido de bonificação',
    regra_icms: 'Regra fiscal ICMS divergente',
    regra_st: 'Regra fiscal ST divergente',
    desconto_total: 'Desconto divergente',
    valor_ipi: 'IPI divergente',
    despesas_tributadas: 'Despesas tributadas divergentes',
    despesas_nao_tributadas: 'Despesas não tributadas divergentes',
    frete: 'Frete divergente',
    frete_adicional: 'Frete adicional divergente',
    icms_st_antecipado: 'ICMS-ST divergente',
    fcp_st_antecipado: 'FCP-ST divergente',
    diferenca_icms: 'ICMS divergente',
    diferenca_fcp: 'FCP divergente',
    diferenca_desonerado: 'Desoneração divergente',
    quantidade: 'Quantidade divergente',
    sem_pedido: 'Sem pedido',
    sem_produtos_cadastrados: 'Sem produtos cadastrados',
    itens: 'Divergência de itens (conferir tipo)',
    comercial: 'Divergência comercial',
    financeira: 'Divergência financeira',
    fiscal: 'Divergência fiscal',
    custo_preco: 'Bloqueio de custo/preço',
    outros: 'Outra divergência',
  });
  // PRÉ-LANÇAMENTO: integração somente leitura com Compradores v2.8.0.
  const CHAVES_COMPRADORES_PRE_CADASTRO = [
    'bsa:compradores-por-nf:local:v2', 'bsa:compradores-por-nf:sessao:v1',
  ];
  const TTL_CADASTRO_NF_LIMPO_MS = 7 * 24 * 60 * 60 * 1000;
  const TEMPO_MAXIMO_PRE_CADASTRO_MS = 12000;
  const TEMPO_MAXIMO_COMPRADOR_PRE_CADASTRO_MS = 60000;
  const ETAPA_PRE_CADASTRO = 'verificando_cadastro_pre_lancamento';
  const CHAVE_ESTADO = 'bs.roboLancadorNotas.estado.v1';
  const CHAVE_AJUSTES = 'bs.roboLancadorNotas.ajustes.v1';

  // STATUS MANUAL FIREBASE
  // Use Ctrl + F e procure por: STATUS MANUAL FIREBASE
  const CHAVE_STATUS_FIREBASE_PENDENTE = 'bs.roboLancadorNotas.statusFirebasePendente.v1';
  const ATRASO_CONFIRMACAO_STATUS_MANUAL_MS = 1600;
  // Use Ctrl + F e procure por: MEMORIA DE NOTAS VERIFICADAS
  // Fica separada da fila atual para sobreviver a recarregamentos e novos mapeamentos.
  const CHAVE_VERIFICADAS = 'bs.roboLancadorNotas.verificadas.v1';
  const CHAVE_MIGRACAO_VERIFICADAS = 'bs.roboLancadorNotas.verificadas.migracao.v1';
  // Chave de acesso (44 dígitos) permite pular JSON ANTES da pesquisa.
  // Consultar e lançar têm memórias distintas: consulta não bloqueia um lançamento futuro.
  const CHAVE_JSON_CONSULTADAS = 'bs.roboLancadorNotas.chavesJsonConsultadas.v1';
  const CHAVE_JSON_LANCADAS = 'bs.roboLancadorNotas.chavesJsonLancadas.v1';
  const CHAVE_MIGRACAO_JSON = 'bs.roboLancadorNotas.chavesJson.migracao.v1';
  const CHAVE_SINAL_AUTOLIB = 'bs.autolib.statusReceber.v1';
  const CHAVE_SALVAR_AUTOLIB = 'bs.autolib.statusReceber.salvarAcionado.v1';
  const CHAVE_CONFIRMACAO_NATIVA_AUTOLIB = 'bs.autolib.statusReceber.confirmacaoNativa.v1';
  const TEMPO_MAXIMO_LIBERACAO_ROMANEIO = 45000;
  const TEMPO_ACEITAR_SEM_COMPROVACAO_MS = 8000;
  const TEMPO_MAXIMO_EXTENSAO_FINANCEIRA_MS = 12000;
  const NOME_JANELA_UNICA = 'bs_robo_lancamento_nota_unica';
  // Cada popup mantém o nfKey que o abriu através das navegações por conversationId.
  const CHAVE_IDENTIDADE_JANELA = 'bs.roboLancadorNotas.identidadeJanela.v1';
  const ABA_ID = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const LIMITE_HISTORICO = 60;
  const TEMPO_MAXIMO_ABERTURA = 20000;
  const TEMPO_MAXIMO_TRANSICAO = 20000;
  // V0.5.22: cada etapa da recuperação de pedidos tem seu próprio relógio.
  const TEMPO_MAXIMO_CORRECAO_PEDIDOS = 60000;
  const TEMPO_MAXIMO_ANALISE_PEDIDOS = 60000; // Extensões antigas.
  const TEMPO_MAXIMO_ANALISE_PEDIDOS_V2 = 300000;
  const TEMPO_MAXIMO_SEM_PROGRESSO_PEDIDOS_V2 = 90000; // Retry individual pode revalidar cadastro após preview.
  // Marcador da extensão ausente: não esperar toda a análise.
  const TEMPO_MAXIMO_INICIAR_ANALISE_PEDIDOS = 12000;

  const INTERVALO_MONITOR = 350;

  // =====================================================
  // FILA JSON DE CHAVES — PESQUISA UMA POR UMA
  // Use Ctrl + F e procure por: FILA JSON DE CHAVES
  // =====================================================
  // Depois do Enter, o robô NÃO clica em Buscar nem dispara outra pesquisa.
  // Ele aguarda somente a consulta automática da própria tela.
  // No modo consulta: se não aparecer em 5s, segue (comportamento preservado).
  // No modo lançamento: até 6s para a NF aparecer, sem alterar o modo consulta.
  // Resposta explícita "nenhuma nota" pode encerrar antes, após estabilizar.
  const TEMPO_MAXIMO_PESQUISA_CHAVE = 5000;
  const TEMPO_MAXIMO_PESQUISA_CHAVE_LANCAR = 6000;
  const TEMPO_MINIMO_RESPOSTA_VAZIA_ESTAVEL = 650;
  // A extensão pode demorar para calcular compradores ausentes do cache Firebase.
  const TEMPO_MAXIMO_COMPRADOR_CHAVE = 60000;
  // Mesmo após a coluna sinalizar "pronta" sem nome, aguardamos até 12 segundos.
  // Ctrl+F: ESPERA EXTRA COMPRADOR JSON
  const TEMPO_EXTRA_SEM_COMPRADOR_CHAVE = 12000;

  // MODO JSON CONSULTA
  // Depois que a linha apareceu, damos uma pequena margem para os ícones
  // e a coluna Carga terminarem de montar antes de ler/gravar o resultado.
  // CONSULTA_RAPIDA_JSON
  // Achou a linha: espera exatamente ~1 segundo e parte para a próxima.
  // Não achou: abandona em 5 segundos e parte para a próxima.
  const TEMPO_APOS_ENCONTRAR_CONSULTA_JSON = 1000;
  const TEMPO_MAXIMO_NFKEY_CONSULTA_JSON = 1000;
  const INTERVALO_PULSO_CONSULTA_JSON = 100;

  let timerConsultaRapidaJson = null;

  // Use Ctrl + F e procure por: REGRA VENCIMENTO DIVERGENCIA FINANCEIRA
  const MAX_DIFERENCA_VENCIMENTO_FINANCEIRO_DIAS = 7;
  const DIAS_PROXIMO_VENCIMENTO_FINANCEIRO = 3;

  const ESTADO_INICIAL = {
    versao: 1,
    fila: [],
    indiceAtual: 0,
    executando: false,
    pausado: false,
    etapaAntesPausa: '',
    etapa: 'sem_fila',
    mensagem: 'Clique em “Mapear” para localizar as notas com comprador.',
    nfKeyAtual: '',
    controladorId: '',
    aberturaSolicitadaEm: 0,
    acaoAtual: '',
    acaoSolicitadaEm: 0,
    acaoDocumentoId: '',
    ultimaTela: '',
    alertaSistema: '',
    alertaEm: '',
    tentativas: {},
    recuperacaoPedidos: null,
    nfKeySelecaoPedidosVisitada: '',
    preCadastroEsperaDesde: 0,
    divergenciaPendente: null,
    crfExec: null,
    historico: [],
    atualizadoEm: '',

    // FILA JSON DE CHAVES
    modoFila: 'grade',

    // 'lancar' = comportamento antigo.
    // 'consulta' = pesquisa e atualiza Firebase sem abrir recebimento.
    modoExecucao: 'lancar',

    pesquisaChaveIniciadaEm: 0,
    pesquisaChaveEnterEm: 0,
    pesquisaChaveResultadoEm: 0,
    pesquisaChaveAssinaturaInicial: '',
    pesquisaChaveSemCompradorDesde: 0,
    liberacaoRomaneioId: '',
    liberacaoRomaneioIniciadaEm: 0,
  };

  let painel = null;
  let janelaNota = null;
  let fechamentoAdiamentoTecnico = null;
  const TEMPO_FECHAMENTO_ADIAMENTO_MS = 3000;
  let monitorOcupado = false;
  // Resultado transitório, nunca reutilizado por outra fila/nota ou após uma pausa.
  let preCadastroEmCurso = null;
  // Cada verificação de estabilidade possui seu próprio relógio.
  // Isso evita que duas verificações consecutivas (ex.: datas e status
  // da divergência financeira) reiniciem o tempo uma da outra.
  const estabilidadePorChave = new Map();

  // Cada documento/janela de recebimento fica preso à nota que o originou.
  // Isso impede uma janela antiga de avançar/abortar a próxima nota da fila.
  let nfKeyDonaDoDocumento = '';
  let documentoEncerradoParaRobo = false;
  const ALERTA_NATIVO = window.alert.bind(window);

  // FIREBASE STATUS RECEBIMENTO
  let firestoreStatus = null;
  let firebaseStatusInicializacao = null;
  const gravacoesStatusFirebaseEmAndamento = new Map();

  async function obterFirestoreStatus() {
    if (firestoreStatus) return firestoreStatus;
    if (firebaseStatusInicializacao) return firebaseStatusInicializacao;

    firebaseStatusInicializacao = (async () => {
      if (!window.firebase?.initializeApp || !window.firebase?.auth || !window.firebase?.firestore) {
        throw new Error('SDK Firebase não carregou no Robô Lançador.');
      }

      let app;
      try {
        app = window.firebase.app(FIREBASE_STATUS_APP);
      } catch {
        app = window.firebase.initializeApp(
          FIREBASE_STATUS_CONFIG,
          FIREBASE_STATUS_APP,
        );
      }

      const auth = app.auth();
      if (!auth.currentUser) {
        await auth.signInAnonymously();
      }

      firestoreStatus = app.firestore();
      return firestoreStatus;
    })().catch((erro) => {
      firebaseStatusInicializacao = null;
      throw erro;
    });

    return firebaseStatusInicializacao;
  }

  function chaveAcessoDaNotaParaFirebase(nota) {
    const candidatos = [
      nota?.chaveAcesso,
      nota?.chave,
      nota?.nfChave,
    ];

    for (const candidato of candidatos) {
      const chave = somenteNumeros(candidato);
      if (chave.length === 44) return chave;
    }

    return '';
  }

  async function gravarStatusRecebimentoFirebase(nota, statusRecebimento) {
    const nfKey = somenteNumeros(nota?.nfKey);
    const status = normalizarTexto(statusRecebimento);

    if (!nfKey || !status) return false;

    const assinatura = `${nfKey}|${status}`;
    if (gravacoesStatusFirebaseEmAndamento.has(assinatura)) {
      return gravacoesStatusFirebaseEmAndamento.get(assinatura);
    }

    const tarefa = (async () => {
      const db = await obterFirestoreStatus();
      const agora = Date.now();
      const dados = {
        nfKey,
        statusRecebimento: status,
        metadadosLinhaAtualizadosEmMs: agora,
        statusRecebimentoAtualizadoEmMs: agora,
        origemStatusRecebimento: 'robo_lancador_notas',
      };

      const chaveAcesso = chaveAcessoDaNotaParaFirebase(nota);
      if (chaveAcesso) {
        dados.chaveAcesso = chaveAcesso;
      }

      await db
        .collection(FIREBASE_STATUS_COLECAO)
        .doc(nfKey)
        .set(dados, { merge: true });

      console.info(
        '[Robô Lançador] Firebase atualizado:',
        nfKey,
        status,
        chaveAcesso || '(chave preservada do documento existente)',
      );

      return true;
    })();

    gravacoesStatusFirebaseEmAndamento.set(assinatura, tarefa);

    try {
      return await tarefa;
    } finally {
      gravacoesStatusFirebaseEmAndamento.delete(assinatura);
    }
  }

  function gravarStatusRecebimentoFirebaseDiscretamente(nota, statusRecebimento) {
    // O Firebase é complemento visual/integração com o InfraDesk.
    // Uma falha de rede/Firebase NÃO pode parar o lançamento na Bluesoft.
    gravarStatusRecebimentoFirebase(
      { ...(nota || {}) },
      statusRecebimento,
    ).catch((erro) => {
      console.warn(
        '[Robô Lançador] Não consegui sincronizar o status no Firebase:',
        normalizarTexto(erro?.message || erro),
      );
    });
  }

  // =====================================================
  // STATUS MANUAL FIREBASE
  // Use Ctrl + F e procure por: STATUS MANUAL FIREBASE
  //
  // Esta parte funciona mesmo quando a página
  // exibirHistorico.action?nfKey=... é aberta diretamente.
  // Não depende de fila, window.name ou notaAtual().
  // =====================================================

  function nfKeyDaPaginaStatusManual() {
    try {
      const url = new URL(location.href);
      const daUrl = somenteNumeros(url.searchParams.get('nfKey') || '');
      if (daUrl) return daUrl;
    } catch {
      // Continua pelos campos da página.
    }

    const candidatos = [
      document.querySelector('input[name="nfKey"]')?.value,
      document.querySelector('input[name="notaFiscalKey"]')?.value,
      document.querySelector('#nfKey')?.value,
      document.querySelector('#notaFiscalKey')?.value,
    ];

    for (const candidato of candidatos) {
      const valor = somenteNumeros(candidato);
      if (valor) return valor;
    }

    return '';
  }

  function statusSelecionadoDaPaginaStatusManual() {
    const select = document.querySelector('#tipoOcorrenciaRecebimentoKey');
    if (!select) return null;

    const opcao = select.options?.[select.selectedIndex] || null;
    const statusRecebimento = normalizarTexto(opcao?.textContent || '');

    if (!statusRecebimento) return null;

    return {
      valor: String(select.value || ''),
      statusRecebimento,
    };
  }

  function lerStatusFirebasePendente() {
    try {
      const bruto = JSON.parse(localStorage.getItem(CHAVE_STATUS_FIREBASE_PENDENTE) || 'null');
      if (!bruto || typeof bruto !== 'object') return null;

      const nfKey = somenteNumeros(bruto.nfKey);
      const statusRecebimento = normalizarTexto(bruto.statusRecebimento);
      const criadoEm = Number(bruto.criadoEm || 0);
      const confirmarDepoisDe = Number(bruto.confirmarDepoisDe || 0);

      if (!nfKey || !statusRecebimento || !criadoEm) return null;

      // Pendente muito antigo não deve reaparecer para sempre.
      if (Date.now() - criadoEm > 10 * 60 * 1000) {
        localStorage.removeItem(CHAVE_STATUS_FIREBASE_PENDENTE);
        return null;
      }

      return {
        ...bruto,
        nfKey,
        statusRecebimento,
        criadoEm,
        confirmarDepoisDe,
      };
    } catch {
      return null;
    }
  }

  function salvarStatusFirebasePendente(nfKey, statusRecebimento) {
    const registro = {
      nfKey: somenteNumeros(nfKey),
      statusRecebimento: normalizarTexto(statusRecebimento),
      criadoEm: Date.now(),
      confirmarDepoisDe: Date.now() + ATRASO_CONFIRMACAO_STATUS_MANUAL_MS,
      urlOrigem: location.href,
    };

    if (!registro.nfKey || !registro.statusRecebimento) return null;

    localStorage.setItem(
      CHAVE_STATUS_FIREBASE_PENDENTE,
      JSON.stringify(registro),
    );

    return registro;
  }

  function limparStatusFirebasePendente(nfKey = '') {
    const atual = lerStatusFirebasePendente();
    if (!atual) {
      localStorage.removeItem(CHAVE_STATUS_FIREBASE_PENDENTE);
      return;
    }

    const chave = somenteNumeros(nfKey);
    if (!chave || atual.nfKey === chave) {
      localStorage.removeItem(CHAVE_STATUS_FIREBASE_PENDENTE);
    }
  }

  let timerStatusFirebasePendente = null;
  let processandoStatusFirebasePendente = false;

  function agendarProcessamentoStatusFirebasePendente(atrasoMs = 0) {
    if (timerStatusFirebasePendente) {
      clearTimeout(timerStatusFirebasePendente);
    }

    timerStatusFirebasePendente = window.setTimeout(() => {
      timerStatusFirebasePendente = null;
      processarStatusFirebasePendente().catch((erro) => {
        console.warn(
          '[Robô Lançador] Falha ao processar status Firebase pendente:',
          normalizarTexto(erro?.message || erro),
        );
      });
    }, Math.max(0, Number(atrasoMs || 0)));
  }

  async function processarStatusFirebasePendente() {
    if (processandoStatusFirebasePendente) return false;

    const pendente = lerStatusFirebasePendente();
    if (!pendente) return false;

    const faltaEsperar = Number(pendente.confirmarDepoisDe || 0) - Date.now();
    if (faltaEsperar > 0) {
      agendarProcessamentoStatusFirebasePendente(faltaEsperar + 50);
      return false;
    }

    // Se ainda estamos na MESMA tela de status após o clique, verificamos se
    // a Bluesoft mostrou um erro antes de escrever no Firebase.
    if (paginaAtual() === 'status_recebimento'
      && nfKeyDaPaginaStatusManual() === pendente.nfKey) {
      const erro = mensagemErroVisivel();
      if (erro) {
        limparStatusFirebasePendente(pendente.nfKey);
        console.warn(
          '[Robô Lançador] Bluesoft mostrou erro após Salvar; Firebase não foi alterado:',
          erro,
        );
        return false;
      }
    }

    processandoStatusFirebasePendente = true;

    try {
      await gravarStatusRecebimentoFirebase(
        { nfKey: pendente.nfKey },
        pendente.statusRecebimento,
      );

      limparStatusFirebasePendente(pendente.nfKey);

      console.info(
        '[Robô Lançador] Status manual sincronizado no Firebase:',
        pendente.nfKey,
        pendente.statusRecebimento,
      );

      return true;
    } finally {
      processandoStatusFirebasePendente = false;
    }
  }

  function statusEstaSendoControladoPelaFila(nfKey) {
    const estado = lerEstado();
    const nota = notaAtual(estado);

    return Boolean(
      estado.executando
      && nota
      && somenteNumeros(nota.nfKey) === somenteNumeros(nfKey)
    );
  }

  function instalarCapturaStatusManualFirebase() {
    if (paginaAtual() !== 'status_recebimento') return;
    if (document.documentElement.dataset.rlnStatusManualFirebase === '1') return;

    document.documentElement.dataset.rlnStatusManualFirebase = '1';

    console.info(
      '[Robô Lançador] Página de status reconhecida para sincronização Firebase.',
      nfKeyDaPaginaStatusManual() || '(nfKey aguardando DOM)',
    );

    document.addEventListener('click', (evento) => {
      const alvo = evento.target instanceof Element ? evento.target : null;
      const botao = alvo?.closest?.('#btnSalvar');
      if (!botao) return;

      const nfKey = nfKeyDaPaginaStatusManual();
      const status = statusSelecionadoDaPaginaStatusManual();

      if (!nfKey || !status?.statusRecebimento) {
        console.warn(
          '[Robô Lançador] Clique em Salvar detectado, mas não consegui ler nfKey/status.',
        );
        return;
      }

      // Se esta tela pertence à fila automática, NÃO antecipamos o Firebase.
      // A lógica v0.4.3 continua sendo a autoridade: grava somente depois que
      // a consulta confirma que a NF realmente saiu.
      if (statusEstaSendoControladoPelaFila(nfKey)) {
        console.info(
          '[Robô Lançador] Salvar pertence à fila automática; Firebase será atualizado após a confirmação da Bluesoft.',
          nfKey,
          status.statusRecebimento,
        );
        return;
      }

      // Tela aberta manualmente: cria uma pendência antes do submit.
      // Assim, mesmo se a Bluesoft recarregar/fechar a página, outra aba do
      // mesmo domínio consegue terminar a gravação após a pequena janela de segurança.
      const pendente = salvarStatusFirebasePendente(
        nfKey,
        status.statusRecebimento,
      );

      if (!pendente) return;

      console.info(
        '[Robô Lançador] Salvar manual detectado; aguardando confirmação curta antes do Firebase:',
        nfKey,
        status.statusRecebimento,
      );

      agendarProcessamentoStatusFirebasePendente(
        ATRASO_CONFIRMACAO_STATUS_MANUAL_MS + 50,
      );
    }, true);

    // Se esta página nasceu de um reload depois do Salvar, pode existir uma
    // pendência criada pelo documento anterior.
    const pendente = lerStatusFirebasePendente();
    if (pendente) {
      const atraso = Math.max(
        0,
        Number(pendente.confirmarDepoisDe || 0) - Date.now(),
      );
      agendarProcessamentoStatusFirebasePendente(atraso + 50);
    }
  }

  function normalizarTexto(valor) {
    return String(valor ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizarComparacao(valor) {
    return normalizarTexto(valor)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  function somenteNumeros(valor) {
    return String(valor ?? '').replace(/\D/g, '');
  }

  function escaparHtml(valor) {
    return String(valor ?? '').replace(/[&<>'"]/g, (caractere) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&#39;',
      '"': '&quot;',
    })[caractere]);
  }

  function agoraHora() {
    return new Date().toLocaleTimeString('pt-BR');
  }

  function paginaAtual() {
    const caminho = location.pathname.replace(/\/{2,}/g, '/');
    if (caminho.includes(URL_CONSULTA)) return 'consulta';
    if (caminho.includes(URL_STATUS_RECEBIMENTO)) return 'status_recebimento';
    if (caminho.includes(URL_DIVERGENCIA_FINANCEIRA)) return 'divergencia_financeira';
    if (caminho.includes(URL_FINAL_PATRIMONIO)) return 'final_patrimonio';
    if (caminho.includes(URL_RECEBIMENTO)) return 'recebimento';
    return 'outra';
  }

  // Use Ctrl + F e procure por: QUALQUER ROTA DA BLUESOFT
  //
  // A fila só nasce/controla novas notas na tela principal da consulta.
  // Depois do clique, a janela nomeada continua sendo a "janela da nota"
  // mesmo que a Bluesoft navegue para outra URL dentro do mesmo domínio.
  function ehTelaInicialDoRobo() {
    return paginaAtual() === 'consulta';
  }

  function ehJanelaDoFluxo() {
    return window.name === NOME_JANELA_UNICA;
  }

  function deveExecutarRoboNestaPagina() {
    // STATUS MANUAL FIREBASE
    // A página de histórico/status também precisa carregar o Tampermonkey
    // quando for aberta DIRETAMENTE em uma aba normal, sem window.name.
    return ehTelaInicialDoRobo()
      || paginaAtual() === 'status_recebimento'
      || ehJanelaDoFluxo();
  }

  function estadoSeguro(parcial) {
    const bruto = parcial && typeof parcial === 'object' ? parcial : {};
    return {
      ...ESTADO_INICIAL,
      ...bruto,
      fila: Array.isArray(bruto.fila) ? bruto.fila : [],
      modoFila: bruto.modoFila === 'chaves_json' ? 'chaves_json' : 'grade',
      modoExecucao: bruto.modoExecucao === 'consulta' ? 'consulta' : 'lancar',
      tentativas: bruto.tentativas && typeof bruto.tentativas === 'object'
        ? bruto.tentativas
        : {},
      recuperacaoPedidos: bruto.recuperacaoPedidos && typeof bruto.recuperacaoPedidos === 'object'
        ? bruto.recuperacaoPedidos
        : null,
      historico: Array.isArray(bruto.historico) ? bruto.historico : [],
    };
  }

  function lerEstado() {
    try {
      return estadoSeguro(JSON.parse(localStorage.getItem(CHAVE_ESTADO) || '{}'));
    } catch {
      return estadoSeguro({});
    }
  }

  function salvarEstado(novoEstado) {
    const pronto = estadoSeguro({
      ...novoEstado,
      atualizadoEm: new Date().toISOString(),
    });
    localStorage.setItem(CHAVE_ESTADO, JSON.stringify(pronto));
    atualizarPainel(pronto);
    atualizarMarcacoesDaGrade(pronto);
    return pronto;
  }

  function alterarEstado(transformador) {
    return salvarEstado(transformador(lerEstado()));
  }

  function registrar(mensagem, tipo = 'info') {
    return alterarEstado((estado) => ({
      ...estado,
      historico: [
        ...estado.historico,
        {
          em: new Date().toISOString(),
          hora: agoraHora(),
          tipo,
          mensagem: normalizarTexto(mensagem),
          etapa: estado.etapa,
          pagina: paginaAtual(),
        },
      ].slice(-LIMITE_HISTORICO),
    }));
  }

  function alertaDoRobo(mensagem) {
    ALERTA_NATIVO(String(mensagem ?? ''));
  }

  function instalarInterceptadorDeAlertas() {
    if (window.alert?.__rlnInterceptado) return;

    const interceptado = function (mensagem) {
      const texto = normalizarTexto(mensagem) || 'A Bluesoft exibiu um alerta sem texto.';
      const estado = lerEstado();
      if (estado.executando && notaAtual(estado)) {
        salvarEstado({
          ...estado,
          pausado: true,
          etapa: 'alerta_do_sistema',
          alertaSistema: texto,
          alertaEm: new Date().toISOString(),
          acaoAtual: '',
          acaoSolicitadaEm: 0,
          mensagem: `A Bluesoft exibiu um alert: ${texto} O robô foi pausado para sua decisão.`,
        });
        registrar(`Automação pausada por alert da Bluesoft: ${texto}`, 'aviso');
      }
      return ALERTA_NATIVO(mensagem);
    };

    Object.defineProperty(interceptado, '__rlnInterceptado', { value: true });
    window.alert = interceptado;
  }

  function notaAtual(estado = lerEstado()) {
    return estado.fila[estado.indiceAtual] || null;
  }

  // AutoAprovar e AutoAbortar são independentes e persistem no navegador.
  function lerAjustes() {
    let salvo = {};
    try { salvo = JSON.parse(localStorage.getItem(CHAVE_AJUSTES) || '{}') || {}; } catch {}
    return {
      minimizado: Boolean(salvo.minimizado),
      autoAprovacaoDivergencias: Boolean(salvo.autoAprovacaoDivergencias),
      // Padrão true para preservar o comportamento anterior até o operador alterar.
      autoAbortar: salvo.autoAbortar === undefined ? true : Boolean(salvo.autoAbortar),
      // Marcado por padrão; false explícito é respeitado em todas as janelas.
      priorizarPedidosAntigos: salvo.priorizarPedidosAntigos !== false,
      modoPedidosCRF: ['melhor','antigo','novo'].includes(salvo.modoPedidosCRF) ? salvo.modoPedidosCRF : 'melhor',
      pularFalhasPesquisaPedidos: salvo.pularFalhasPesquisaPedidos === true,
      falhaAutoAprovacao: 'abortar',
      acaoItensBloqueadosCustoPreco: 'abortar',
      acaoTelaDesconhecida: 'abortar',
    };
  }

  // AutoAbortar OFF é a trava geral de avanço por falha de lançamento.
  // A preferência de adiamento técnico permanece salva, mas só vale com a trava ligada.
  function podeAdiarFalhaTecnicaPedidos(ajustes = lerAjustes()) {
    return ajustes.autoAbortar === true && ajustes.pularFalhasPesquisaPedidos === true;
  }

  function salvarAjustes(parcial = {}) {
    const atuais = lerAjustes();
    localStorage.setItem(CHAVE_AJUSTES, JSON.stringify({ ...atuais, ...parcial }));
  }

  // =====================================================
  // MEMÓRIA DE NOTAS VERIFICADAS
  // =====================================================
  function lerNotasVerificadas() {
    try {
      const salvo = JSON.parse(localStorage.getItem(CHAVE_VERIFICADAS) || '[]');
      if (!Array.isArray(salvo)) return new Set();
      return new Set(salvo.map((nfKey) => somenteNumeros(nfKey)).filter(Boolean));
    } catch {
      return new Set();
    }
  }

  function salvarNotasVerificadas(verificadas) {
    const lista = [...verificadas]
      .map((nfKey) => somenteNumeros(nfKey))
      .filter(Boolean);
    localStorage.setItem(CHAVE_VERIFICADAS, JSON.stringify([...new Set(lista)]));
    atualizarPainel();
    atualizarMarcacoesDaGrade();
  }

  function marcarNotaVerificada(nfKey) {
    const chave = somenteNumeros(nfKey);
    if (!chave) return false;
    const verificadas = lerNotasVerificadas();
    if (verificadas.has(chave)) return false;
    verificadas.add(chave);
    salvarNotasVerificadas(verificadas);
    return true;
  }

  function chaveDeMemoriaJson(modo = 'lancar') {
    return modo === 'consulta' ? CHAVE_JSON_CONSULTADAS : CHAVE_JSON_LANCADAS;
  }

  function lerChavesJsonVerificadas(modo = 'lancar') {
    try {
      const salvo = JSON.parse(localStorage.getItem(chaveDeMemoriaJson(modo)) || '[]');
      return new Set(Array.isArray(salvo)
        ? salvo.map(somenteNumeros).filter(chave => chave.length === 44) : []);
    } catch { return new Set(); }
  }

  function marcarChaveJsonVerificada(chaveAcesso, modo = 'lancar') {
    const chave = somenteNumeros(chaveAcesso);
    if (chave.length !== 44) return false;
    const verificadas = lerChavesJsonVerificadas(modo);
    if (verificadas.has(chave)) return false;
    verificadas.add(chave);
    localStorage.setItem(chaveDeMemoriaJson(modo), JSON.stringify([...verificadas]));
    atualizarPainel();
    return true;
  }

  function migrarChavesJsonDaFilaAnterior() {
    if (localStorage.getItem(CHAVE_MIGRACAO_JSON) === '1') return;
    const estado = lerEstado();
    if (estado.modoFila === 'chaves_json') {
      const consulta = lerChavesJsonVerificadas('consulta');
      const lancar = lerChavesJsonVerificadas('lancar');
      const verificadasNf = lerNotasVerificadas();
      for (const nota of estado.fila) {
        const chave = somenteNumeros(nota.chaveAcesso);
        if (chave.length !== 44) continue;
        if (estado.modoExecucao === 'consulta' && ['consultada', 'nao_encontrada'].includes(nota.status)) {
          consulta.add(chave);
        }
        if (estado.modoExecucao === 'lancar' && (
          (nota.status === 'concluida' && nota.finalizadaEm) ||
          (nota.status === 'ignorada' && nota.statusRecebimentoJaExistente === 'Receber' && nota.finalizadaEm)
        )) {
          lancar.add(chave);
        }
      }
      localStorage.setItem(CHAVE_JSON_CONSULTADAS, JSON.stringify([...consulta]));
      localStorage.setItem(CHAVE_JSON_LANCADAS, JSON.stringify([...lancar]));
    }
    localStorage.setItem(CHAVE_MIGRACAO_JSON, '1');
  }

  function totalMemoriasVerificadas() {
    return lerNotasVerificadas().size
      + lerChavesJsonVerificadas('lancar').size
      + lerChavesJsonVerificadas('consulta').size;
  }

  function migrarVerificadasDaFilaAtual() {
    // V0.5.29: não importar recebimentos antigos nem recriar memória limpa.
    // Os registros existentes (inclusive recuperados manualmente) ficam intactos.
    if (localStorage.getItem(CHAVE_MIGRACAO_VERIFICADAS) === '1') return;
    localStorage.setItem(CHAVE_MIGRACAO_VERIFICADAS, '1');
  }

  // V0.5.29: verificada (resultado de negócio) não equivale a recebida.
  // Nunca usar um relatório antigo como evidência de uma nova finalização.
  function motivoTecnicoParaMemoria(motivo) {
    const texto = normalizarComparacao(motivo);
    return /falha tecnica|falha repetida \d+\/\d+|contexto inconsistente|pesquisa inconclusiva|\btimeout\b|\bhttp\s*(?:5\d\d|429|408)\b|bad gateway|gateway timeout|erro interno do servidor|janela fechou|nao mudou (?:de tela|dentro do tempo)|sem mudar de tela|tempo (?:limite|esperado)|nao respondeu|tela de recebimento desconhecida|controle .{0,40}auto aprovacao.{0,40}nao apareceu|nao (?:foi possivel|consegui|conseguiu) confirmar (?:o comprador|os compradores|o cadastro)/.test(texto);
  }

  function abortoComResultadoDefinitivo(registro, motivo, opcoes = {}) {
    if (opcoes.marcarVerificada === false || opcoes.falhaTecnica === true || motivoTecnicoParaMemoria(motivo)) return false;
    // Cancelamento não é uma divergência comercial/fiscal/financeira ou de pedidos.
    if (opcoes.cancelamentoConfirmado === true) return false;
    return Boolean(registro && registro.statusFinal === 'abortada' &&
      Array.isArray(registro.tipos) && registro.tipos.some(tipo =>
        Object.hasOwn(TIPOS_DIVERGENCIA, tipo) && !['itens', 'outros'].includes(tipo)));
  }

  function candidatosRecuperarVerificadas(estado, registros, chavesGrade, verificadas, desde) {
    const filaPorNf = new Map(estado.fila.map(n => [somenteNumeros(n.nfKey), n]));
    return Object.entries(registros).flatMap(([key, r]) => {
      const nf = somenteNumeros(r?.nfKey);
      const fim = Date.parse(r?.finalizadaEm || '');
      if (!nf || key !== nf || !chavesGrade.has(nf) || verificadas.has(nf) ||
          !Number.isFinite(fim) || fim < desde || fim > Date.now() ||
          !abortoComResultadoDefinitivo(r, r.motivo) || r.verificacaoDefinitiva === false) return [];
      const atual = filaPorNf.get(nf);
      // Se ainda temos evidência de uma tentativa posterior não conclusiva, não
      // restaurar um registro antigo. Nunca incluir nota adiada da fila disponível.
      if (atual?.status === 'adiada_tecnica' ||
          (atual?.finalizadaEm && Date.parse(atual.finalizadaEm) >= fim &&
            (['nao_confirmada', 'ignorada'].includes(atual.status) ||
              atual.verificadaNoMapeamento === false || motivoTecnicoParaMemoria(atual.detalheStatus)))) return [];
      return [r];
    });
  }

  function recuperarVerificadasDoRelatorio() {
    if (paginaAtual() !== 'consulta') return;
    const estado = lerEstado();
    if (estado.executando && estado.indiceAtual < estado.fila.length) {
      alertaDoRobo('Termine a fila antes de recuperar verificadas.'); return;
    }
    const hoje = new Date();
    const pad = n => String(n).padStart(2, '0');
    const padrao = `${hoje.getFullYear()}-${pad(hoje.getMonth()+1)}-${pad(hoje.getDate())} 00:00`;
    const entrada = window.prompt('Recuperar somente divergências da grade atual, registradas desde qual data/hora local?\nFormato: AAAA-MM-DD HH:mm', padrao);
    if (entrada === null) return;
    const texto = entrada.trim();
    const desde = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(texto) ? Date.parse(texto.replace(' ', 'T')) : NaN;
    if (!Number.isFinite(desde) || desde > Date.now()) { alertaDoRobo('Data/hora inválida. Nenhuma memória foi alterada.'); return; }
    const chaves = new Set(obterResumoDaGrade().notas.map(n => somenteNumeros(n.nfKey)));
    const candidatos = candidatosRecuperarVerificadas(estado, lerRelatorioDivergencias(), chaves, lerNotasVerificadas(), desde);
    if (!candidatos.length) { alertaDoRobo('Nenhum aborto definitivo recuperável na grade e período informados.'); return; }
    console.table(candidatos.map(r => ({ nfKey: r.nfKey, NF: r.numero, comprador: r.comprador, divergencias: r.tipos.join(', '), finalizadaEm: r.finalizadaEm })));
    const confirmou = window.confirm(`Recuperar ${candidatos.length} NF(s) como verificadas, NÃO lançadas?\n` +
      'Somente registros do relatório da grade atual, desde ' + texto + '.\n' +
      'A lista completa foi exibida no console (F12). Se o relatório contiver registros antigos que deseja reavaliar, cancele e ajuste a data/hora.\n' +
      'O histórico de uma fila já substituída não pode ser recuperado integralmente.\n\n' +
      'Após confirmar, clique em Mapear novamente. Nenhuma nota será alterada na Bluesoft.');
    if (!confirmou) return;
    const atual = lerEstado();
    if (atual.executando && atual.indiceAtual < atual.fila.length) return;
    const verificadas = lerNotasVerificadas();
    const finais = candidatosRecuperarVerificadas(atual, lerRelatorioDivergencias(), chaves, verificadas, desde);
    // Só recuperar o que estava na prévia confirmada pelo usuário.
    const aprovados = new Map(candidatos.map(r => [r.nfKey, r.finalizadaEm]));
    let adicionadas = 0;
    for (const r of finais) if (aprovados.get(r.nfKey) === r.finalizadaEm) {
      verificadas.add(r.nfKey); adicionadas++;
    }
    if (adicionadas) salvarNotasVerificadas(verificadas);
    registrar(`${adicionadas} divergência(s) recuperada(s) na memória de verificadas. Remapeie a grade.`, 'info');
    alertaDoRobo(`${adicionadas} NF(s) recuperada(s). Clique em Mapear antes de iniciar a fila.`);
  }

  function limparNotasVerificadas() {
    const estado = lerEstado();
    if (estado.executando && estado.indiceAtual < estado.fila.length) {
      alertaDoRobo('Pause ou termine a fila atual antes de limpar as notas verificadas.');
      return;
    }

    const quantidade = totalMemoriasVerificadas();
    if (!quantidade) {
      alertaDoRobo('Não há notas verificadas gravadas.');
      return;
    }

    const confirmou = window.confirm(
      `Limpar ${quantidade} registro(s) verificado(s) (NF e JSON)?\n\nElas poderão ser pesquisadas novamente. Isso não altera nada na Bluesoft.`,
    );
    if (!confirmou) return;

    localStorage.removeItem(CHAVE_VERIFICADAS);
    localStorage.removeItem(CHAVE_JSON_CONSULTADAS);
    localStorage.removeItem(CHAVE_JSON_LANCADAS);
    atualizarPainel();
    atualizarMarcacoesDaGrade();
    registrar('Memória de notas verificadas limpa pelo usuário.', 'aviso');
  }

  // =====================================================
  // RETOMADA DISCRETA APÓS RECARREGAR A CONSULTA
  // =====================================================
  function reassumirControleAposRecarregar() {
    if (paginaAtual() !== 'consulta') return;

    const estado = lerEstado();
    const possuiFilaAtiva = estado.executando
      && !estado.pausado
      && estado.indiceAtual < estado.fila.length
      && estado.etapa !== 'fila_concluida';

    if (!possuiFilaAtiva || estado.controladorId === ABA_ID) return;

    salvarEstado({
      ...estado,
      controladorId: ABA_ID,
      mensagem: estado.mensagem || 'Fila retomada após recarregar a página.',
    });
  }

  // =====================================================
  // ITENS BLOQUEADOS POR CUSTO/PREÇO — FORNECEDORES LIBERADOS
  // =====================================================
  function fornecedorAtualDaTela() {
    const container = document.querySelector('#fornecedor');
    const link = container?.querySelector('a[onclick*="pessoaKey="]');
    const nome = normalizarTexto(link?.textContent || container?.textContent || '')
      .replace(/\(Habilitado na SEFAZ\)/gi, '')
      .replace(/\(Inabilitado na SEFAZ\)/gi, '')
      .trim();
    const onclick = String(link?.getAttribute('onclick') || '');
    const pessoaKey = onclick.match(/pessoaKey=(\d+)/i)?.[1] || '';
    const chave = pessoaKey
      ? `pessoa:${pessoaKey}`
      : (nome ? `nome:${normalizarComparacao(nome)}` : '');

    return { chave, pessoaKey, nome };
  }

  function elementoVisivel(elemento) {
    if (!elemento || !document.documentElement.contains(elemento)) return false;
    const estilo = getComputedStyle(elemento);
    const caixa = elemento.getBoundingClientRect();
    return estilo.display !== 'none'
      && estilo.visibility !== 'hidden'
      && estilo.opacity !== '0'
      && caixa.width > 0
      && caixa.height > 0;
  }

  function linhasBrutasDaConsulta() {
    if (paginaAtual() !== 'consulta') return [];
    return Array.from(document.querySelectorAll('tr.nowrap'))
      .filter((linha) => linha.querySelector(
        'input[type="hidden"][name^="notaFiscalKey"], input[type="hidden"][id^="notaFiscalKey"]',
      ));
  }

  function linhasDaConsulta() {
    return linhasBrutasDaConsulta().filter((linha) => iconeNotaDaLinha(linha));
  }

  function nfKeyDaLinha(linha) {
    const oculto = linha.querySelector(
      'input[type="hidden"][name^="notaFiscalKey"], input[type="hidden"][id^="notaFiscalKey"]',
    );
    if (somenteNumeros(oculto?.value)) return somenteNumeros(oculto.value);
    if (somenteNumeros(linha.dataset.clnCompradorNota)) return somenteNumeros(linha.dataset.clnCompradorNota);
    return (linha.outerHTML.match(/visualizarNotaFiscal\((\d+)/) || [])[1] || '';
  }

  function iconeNotaDaLinha(linha) {
    const seletores = [
      'img#icone-nota[onclick*="visualizarNotaFiscal"]',
      '.iconeNota img[onclick*="visualizarNotaFiscal"]',
      'img.iconeNota[onclick*="visualizarNotaFiscal"]',
    ];
    for (const seletor of seletores) {
      const encontrado = linha.querySelector(seletor);
      if (encontrado) return encontrado;
    }
    return null;
  }

  function compradorDaLinha(linha) {
    const celula = linha.querySelector('.cln-comprador-nfe-celula');
    if (!celula) return { pronto: false, nome: '' };

    const renderizado = celula.getAttribute('data-cln-comprador-renderizado') === nfKeyDaLinha(linha);
    // A extensão marca a célula como "renderizada" MESMO durante "Aguardando"
    // e "Consultando produtos". Só esse atributo NÃO comprova que terminou.
    // Caso contrário o lançador pula a NF antes do Firebase/Bluesoft responder.
    const emConsulta = Boolean(celula.querySelector('.cln-comprador-nfe-status'));
    const nomes = Array.from(celula.querySelectorAll('.cln-comprador-nfe-nome'))
      .map((elemento) => normalizarTexto(elemento.textContent))
      .filter(Boolean);

    const nome = [...new Set(nomes)].join(', ');
    const comparacao = normalizarComparacao(nome);
    const catalogo = catalogoAtivoCrf();
    const valorInvalido = !nome
      || comparacao === '-'
      || comparacao.includes('sem comprador')
      || comparacao.includes('nao encontrado')
      || comparacao.includes('buscando');

    return {
      pronto: renderizado && !emConsulta && Boolean(catalogo) &&
        (valorInvalido || nomes.every(n => catalogo.has(normalizarComparacao(n)))),
      nome: valorInvalido ? '' : nome,
    };
  }

  // =====================================================
  // COMPRADORES SELECIONADOS
  // O catálogo vem da extensão Comprador na Consulta (mesma origem).
  // "todos" preserva o comportamento antigo; a seleção é persistente.
  // =====================================================
  function nomesEmComprador(comprador) {
    return String(comprador || '').split(/\s*,\s*/).map(normalizarTexto).filter(Boolean);
  }

  // CRF: catálogo confirmado pelo módulo Compradores v2.9.0; nenhum acesso Firebase.
  function catalogoAtivoCrf() {
    try {
      const c = JSON.parse(localStorage.getItem(CHAVE_SETORES_CRF) || 'null');
      const t = c?.coletadoEm;
      if (c?.v !== 1 || !Number.isFinite(t) || t > Date.now() || Date.now()-t >= TTL_SETORES_CRF || !Array.isArray(c.linhas) || !c.linhas.length) return null;
      const chaves = new Set(), nomes = new Map();
      for (const l of c.linhas) {
        const k = String(l?.setorKey || ''), nome = normalizarTexto(l?.comprador);
        if (!/^\d+$/.test(k) || chaves.has(k) || typeof l?.ativo !== 'boolean' || !nome) return null;
        chaves.add(k);
        if (l.ativo) nomes.set(normalizarComparacao(nome), nome);
      }
      return nomes.size ? nomes : null;
    } catch (_) { return null; }
  }

  function lerIgnoradosCrf() {
    try {
      const raw = localStorage.getItem(CHAVE_IGNORADOS_COMPRADORES);
      if (raw === null) return [...IGNORADOS_PADRAO_CRF];
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.every(n => typeof n === 'string' && normalizarTexto(n))) return [...new Set(arr.map(normalizarTexto))];
    } catch (_) {}
    return [...IGNORADOS_PADRAO_CRF];
  }

  function mudarIgnoradoCrf(nome, marcado) {
    nome = normalizarTexto(nome);
    if (!nome) return;
    const nomes = new Map(lerIgnoradosCrf().map(n => [normalizarComparacao(n), n]));
    if (marcado) nomes.set(normalizarComparacao(nome), nome);
    else nomes.delete(normalizarComparacao(nome));
    localStorage.setItem(CHAVE_IGNORADOS_COMPRADORES, JSON.stringify([...nomes.values()]));
    atualizarPainel();
  }

  function cancelamentoCacheCrf(nfKey) {
    const chave = String(nfKey || '');
    if (!/^\d+$/.test(chave)) return false;
    try {
      const c = JSON.parse(localStorage.getItem(CHAVE_SEFAZ_CRF) || 'null');
      const agora = Date.now();
      return c?.v === 1 && Array.isArray(c.r) && c.r.some(r => Array.isArray(r) && r.length === 3 &&
        String(r[0]) === chave && r[1] === 'C' && Number.isFinite(r[2]) && r[2] <= agora && agora-r[2] < TTL_SEFAZ_CRF);
    } catch (_) { return false; }
  }

  function lerSelecaoCompradores() {
    try {
      const salvo = JSON.parse(localStorage.getItem(CHAVE_SELECAO_COMPRADORES) || 'null');
      if (salvo?.modo !== 'selecionados' || !Array.isArray(salvo.nomes)) {
        return { modo: 'todos', nomes: [] };
      }
      return {
        modo: 'selecionados',
        nomes: [...new Set(salvo.nomes.map(normalizarTexto).filter(Boolean))],
      };
    } catch {
      return { modo: 'todos', nomes: [] };
    }
  }

  function salvarSelecaoCompradores(selecao) {
    localStorage.setItem(CHAVE_SELECAO_COMPRADORES, JSON.stringify(selecao));
    atualizarPainel();
  }

  function nomesDisponiveisCompradores() {
    return [...(catalogoAtivoCrf()?.values() || [])].sort((x,y) => x.localeCompare(y,'pt-BR'));
  }

  function compradorEstaSelecionado(nome) {
    const catalogo = catalogoAtivoCrf();
    if (!catalogo) return false;
    const nomes = nomesEmComprador(nome).map(normalizarComparacao);
    if (!nomes.length || nomes.some(n => !catalogo.has(n))) return false;
    const ignorados = new Set(lerIgnoradosCrf().map(normalizarComparacao));
    const selecao = lerSelecaoCompradores();
    const selecionados = new Set(selecao.nomes.map(normalizarComparacao));
    return nomes.some(n => !ignorados.has(n) && (selecao.modo === 'todos' || selecionados.has(n)));
  }

  function mudarSelecaoComprador(nome, marcado) {
    const nomes = nomesDisponiveisCompradores();
    const atual = lerSelecaoCompradores();
    const selecionados = new Set((atual.modo === 'todos' ? nomes : atual.nomes).map(normalizarComparacao));
    const chave = normalizarComparacao(nome);
    if (marcado) selecionados.add(chave);
    else selecionados.delete(chave);
    salvarSelecaoCompradores({
      modo: 'selecionados',
      nomes: nomes.filter(item => selecionados.has(normalizarComparacao(item))),
    });
  }

  // =====================================================
  // REGISTRO LOCAL DAS DIVERGÊNCIAS — somente aborto efetivamente finalizado.
  // Detecções durante o fluxo são provisórias e não alimentam o WhatsApp.
  // =====================================================
  function lerRelatorioDivergencias() {
    try {
      const dados = JSON.parse(localStorage.getItem(CHAVE_RELATORIO_DIVERGENCIAS) || '{}');
      return dados && typeof dados === 'object' && !Array.isArray(dados) ? dados : {};
    } catch {
      return {};
    }
  }

  function gravarRelatorioDivergencias(registros) {
    // Mantém até 2500 notas. Uma nova execução não apaga as anteriores.
    const entradas = Object.entries(registros).sort((x, y) =>
      Number(y[1]?.atualizadoEm || 0) - Number(x[1]?.atualizadoEm || 0)).slice(0, 2500);
    localStorage.setItem(CHAVE_RELATORIO_DIVERGENCIAS, JSON.stringify(Object.fromEntries(entradas)));
    atualizarPainel();
  }

  function combinarTiposDivergencia(tipos, novos) {
    const lista = [...new Set([...(Array.isArray(tipos) ? tipos : []), ...novos])]
      .filter(tipo => Object.hasOwn(TIPOS_DIVERGENCIA, tipo));
    return lista.some(tipo => tipo !== 'itens' && tipo !== 'outros')
      ? lista.filter(tipo => tipo !== 'itens' && tipo !== 'outros') : lista;
  }

  // CRF 0.5.35: impedimento acumulado é diferente de alerta provisório da tela.
  function crfExecAtual(estado = lerEstado(), nota = notaAtual(estado)) {
    const r = estado.crfExec;
    return r?.v === 1 && r.nfKey === somenteNumeros(nota?.nfKey) && r.indice === estado.indiceAtual && typeof r.id === 'string' && Array.isArray(r.bloqueios) ? r : null;
  }
  function crfNovo(estado, nota) {
    return {v:1, nfKey:somenteNumeros(nota.nfKey), indice:estado.indiceAtual, id:ABA_ID+'-'+Date.now(), inicio:Date.now(), bloqueios:[], totalizacaoOk:false, pedidoVarredura:null, autorizacao:null};
  }
  function crfAtualizar(fn) {
    const e=lerEstado(), r=crfExecAtual(e);
    if(!r || !e.executando || !conferirIdentidadeDaNota()) throw new Error('CRF: execução ou NF não comprovada; nenhuma liberação autorizada.');
    return salvarEstado({...e, crfExec:fn(r)}).crfExec;
  }
  function crfAcumular(tipo, motivo, itens=[]) {
    return crfAtualizar(r=>{
      const b={tipo,motivo:normalizarTexto(motivo),itens};
      const chave=JSON.stringify(b);
      return {...r,autorizacao:null,bloqueios:r.bloqueios.some(x=>JSON.stringify(x)===chave)?r.bloqueios:[...r.bloqueios,b]};
    });
  }
  function crfMotivo(r) {return r.bloqueios.map(b=>b.motivo).filter(Boolean).join(' / ');}
  function crfTipos(r) {return [...new Set(r?.bloqueios?.map(b=>b.tipo).filter(t=>Object.hasOwn(TIPOS_DIVERGENCIA,t))||[])];}
  function crfRelatorioValido(rel, pedido, cid) {
    return !!pedido && rel?.contract==='crf-divergencias-varredura' && rel.schemaVersion===2 && rel.nfKey===pedido.nfKey && rel.cid===cid && rel.pedidoRobo===pedido.id && rel.execucaoRobo===pedido.execucaoRobo && Number(rel.inicio)>=pedido.em-1000 && Number(rel.atualizadoEm)>=Number(rel.inicio) && rel.atualizadoEm<=Date.now()+1000 && Array.isArray(rel.itens) && Array.isArray(rel.aprovados) && Number.isInteger(rel.totalDivergencias) && rel.totalDivergencias>0 && rel.itens.length===rel.analisados && new Set(rel.itens.map(i=>i.divergenciaKey)).size===rel.itens.length;
  }
  function crfTipoCampo(c) {
    if (c.status==='regra-icms-diferente'||(c.categoria==='fiscal'&&/regra.*icms/i.test(c.motivo||'')))return 'regra_icms';
    if(c.status==='regra-st-diferente'||(c.categoria==='fiscal'&&/regra.*st/i.test(c.motivo||'')))return 'regra_st';
    if(c.chave==='total_diferenca')return '';
    return Object.hasOwn(TIPOS_DIVERGENCIA,c.chave)?c.chave:c.categoria==='fiscal'?'fiscal':'comercial';
  }
  function crfConsumirVarredura(rel) {
    for(const i of rel.itens.filter(i=>i.estado==='impeditiva')) {
      const tipos=[...new Set((i.impeditivos||[]).map(crfTipoCampo).filter(Boolean))];
      for(const t of tipos.length?tipos:['valor'])crfAcumular(t,TIPOS_DIVERGENCIA[t],[{produtoKey:String(i.produtoKey),divergenciaKey:String(i.divergenciaKey),descricao:i.descricao,campos:(i.impeditivos||[]).filter(c=>crfTipoCampo(c)===t)}]);
    }
  }
  function crfVarreduraConcluida(r) {
    if(!r?.pedidoVarredura)return true;
    try {
      const s=JSON.parse(sessionStorage.getItem('crf:divergencias:varredura:v1')||'null');
      return s?.id && s.nfKey===r.nfKey && s.pedidoRobo===r.pedidoVarredura.id && s.execucaoRobo===r.id && s.cid===r.pedidoVarredura.cid && s.fase==='concluida' && s.keys.length>0 && s.keys.every(k=>s.itens[k]?.estado==='dentro' && s.aprovados[k]?.produtoKey===s.itens[k].produtoKey);
    }catch(_){return false;}
  }
  // Somente liberação automática. O registro não é apagado ao sair de uma tela.
  function crfDecisaoFinal(r) {
    if(!r)return {ok:false,tecnica:true,motivo:'Execução CRF ausente ou não comprovada.'};
    if(r.bloqueios.length)return {ok:false,tecnica:false,motivo:crfMotivo(r)};
    if(!r.totalizacaoOk || !crfVarreduraConcluida(r))return {ok:false,tecnica:true,motivo:'Totalização ou varredura ainda não confirmada.'};
    return {ok:true};
  }

  function pendenciaDivergenciaDaNota(estado, nota) {
    const p = estado.divergenciaPendente;
    return p && p.nfKey === somenteNumeros(nota?.nfKey)
      && p.indice === estado.indiceAtual ? p : null;
  }

  function registrarDivergenciaNota(tipo, nota = notaAtual()) {
    if (!Object.hasOwn(TIPOS_DIVERGENCIA, tipo) || !nota || documentoEncerradoParaRobo) return;
    if (paginaAtual() !== 'consulta' && (!ehJanelaDoFluxo() || !conferirIdentidadeDaNota())) return;
    const estado = lerEstado();
    if (estado.modoExecucao === 'consulta' || !estado.executando) return;
    const nfKey = somenteNumeros(nota.nfKey);
    if (!nfKey || nfKey !== somenteNumeros(notaAtual(estado)?.nfKey)) return;
    const tela = paginaAtual() === 'consulta' ? 'pre_lancamento' : detectarTelaDoFluxo();
    const anterior = pendenciaDivergenciaDaNota(estado, nota);
    const tipos = combinarTiposDivergencia(anterior?.tela === tela ? anterior.tipos : [], [tipo]);
    const pendente = { nfKey, indice: estado.indiceAtual, tela, tipos };
    if (tela === 'itens_nao_encontrados' && tipos.includes('sem_pedido')) {
      // Somente a decisão final desta tela. A primeira tentativa, ainda
      // corrigível pela seleção, nunca entra no relatório.
      const exec = crfExecAtual(estado, nota);
      pendente.execucao = exec?.id;
      const qtd = document.querySelectorAll('#tabelaItensNaoPedidos tbody tr').length;
      pendente.totalSemPedido = qtd;
      if (nomesEmComprador(nota.comprador).length > 1 && qtd !== exec?.totalFaturados) {
        pendente.itensSemPedido = crfLerItensSemPedido();
      }
    }
    if (JSON.stringify(anterior) === JSON.stringify(pendente)) return;
    salvarEstado({ ...estado, divergenciaPendente: pendente });
  }

  function registroAbortoDivergencia(nota, tipos, motivo, finalizadaEm) {
    const nfKey = somenteNumeros(nota?.nfKey);
    return {
      nfKey,
      numero: normalizarTexto(nota.nota || numeroNfDaChaveAcesso(nota.chaveAcesso) || nfKey),
      comprador: normalizarTexto(nota.comprador),
      chaveAcesso: somenteNumeros(nota.chaveAcesso),
      tipos, statusFinal: 'abortada', motivo: normalizarTexto(motivo),
      finalizadaEm, atualizadoEm: Date.parse(finalizadaEm) || Date.now(),
    };
  }

  // Migração única: v1 fica intacta, fora do relatório. Só a fila disponível
  // comprova quais registros antigos efetivamente terminaram em aborto.
  function migrarRelatorioDivergenciasLegado() {
    if (localStorage.getItem(CHAVE_RELATORIO_DIVERGENCIAS) !== null) return;
    let legado = {};
    try { legado = JSON.parse(localStorage.getItem(CHAVE_RELATORIO_DIVERGENCIAS_LEGADO) || '{}') || {}; } catch {}
    const estado = lerEstado();
    const verificadas = lerNotasVerificadas();
    const registros = {};
    if (estado.modoExecucao !== 'consulta') {
      for (const nota of estado.fila) {
        const nfKey = somenteNumeros(nota.nfKey);
        const antigo = legado[nfKey];
        if (!nfKey || nota.status !== 'abortada' || !nota.finalizadaEm || !antigo || verificadas.has(nfKey)) continue;
        // Não atribuir à execução atual um registro criado depois do aborto.
        if (Number(antigo.atualizadoEm) > Date.parse(nota.finalizadaEm) + 1000) continue;
        const tipos = combinarTiposDivergencia([], Array.isArray(antigo.tipos) ? antigo.tipos : []);
        if (!tipos.length) continue;
        registros[nfKey] = { ...registroAbortoDivergencia(nota, tipos, nota.detalheStatus, nota.finalizadaEm), migradoDoLegado: true };
      }
    }
    localStorage.setItem(CHAVE_RELATORIO_DIVERGENCIAS, JSON.stringify(registros));
  }

  function aplicarResultadoAoRelatorio(estado, nota, status, motivo, finalizadaEm, grade = null, opcoes = {}) {
    if (estado.modoExecucao === 'consulta') return;
    const nfKey = somenteNumeros(nota?.nfKey);
    if (!nfKey) return;
    const registros = lerRelatorioDivergencias();
    if (status === 'concluida' || (status === 'ignorada' && nota.statusRecebimentoJaExistente === 'Receber')) {
      if (registros[nfKey]) { delete registros[nfKey]; gravarRelatorioDivergencias(registros); }
      return;
    }
    if (status !== 'abortada') return;
    const pendente = pendenciaDivergenciaDaNota(estado, nota);
    const telaGrade = estado.ultimaTela === 'divergencia_itens' || pendente?.tela === 'divergencia_itens' || grade !== null;
    const crf = crfExecAtual(estado, nota);
    const telaFaltas = pendente?.tela === 'itens_nao_encontrados' && pendente.execucao &&
      pendente.execucao === crf?.id && pendente.tipos?.includes('sem_pedido') && pendente.totalSemPedido > 0;
    const faltas = telaFaltas && Array.isArray(pendente.itensSemPedido) ? pendente.itensSemPedido : [];
    const adicionais = crf?.bloqueios?.length ? (telaFaltas ? ['sem_pedido'] : [])
      : telaGrade ? (grade?.tipos || []) : combinarTiposDivergencia(pendente?.tipos, tiposDivergenciaPorMotivo(motivo));
    const tipos = combinarTiposDivergencia(crfTipos(crf), adicionais)
      .filter(tipo => tipo !== 'sem_pedido' || !estado.tentativas[`${nota.nfKey}:pesquisa_pedidos_incompleta`]);
    if (!tipos.length) return; // aborto técnico/manual sem divergência identificada
    registros[nfKey] = registroAbortoDivergencia(nota, tipos, motivo, finalizadaEm);
    // Total verificado antes de abrir, restrito à NF/execução atual; não depende de TTL do cache.
    if (Number.isSafeInteger(crf?.totalFaturados) && crf.totalFaturados > 0) {
      registros[nfKey].crfTotalFaturados = crf.totalFaturados;
    }
    if(crf?.bloqueios.length) { registros[nfKey].crfBloqueios=crf.bloqueios; registros[nfKey].crfContagens=crfContagens(nota,crf); }
    if (opcoes.forcarAvancoManual === true && nota.status === 'pausada_para_analise' && pendente?.tipos?.length) {
      registros[nfKey].crfMotivoContagem = normalizarTexto(nota.detalheStatus);
    }
    if (faltas.length && tipos.includes('sem_pedido') && nomesEmComprador(nota.comprador).length > 1) {
      const item = registros[nfKey];
      item.crfItensSemPedido = faltas;
      crfAplicarItensSemPedido(item, faltas, crfFontesItensSemPedido());
    }
    registros[nfKey].crfResumoItens = crfResumoItensRelatorio(registros[nfKey]);
    if (telaGrade && grade) registros[nfKey].avaliacaoAuto = { itemKey: grade.itemKey, limites: grade.limites, impeditivos: grade.impeditivos, incertos: grade.incertos };
    registros[nfKey].verificacaoDefinitiva = abortoComResultadoDefinitivo(registros[nfKey], motivo, opcoes);
    gravarRelatorioDivergencias(registros);
    return registros[nfKey];
  }

  // V0.5.22: nunca acumula os destaques brutos dos produtos visitados.
  // Consome somente a avaliação do item atual, calculada pela Auto aprovação.
  function lerAvaliacaoGrade(doc = document) {
    const form = doc.querySelector('#formDivergencia[action*="salvarDivergencia"]');
    const tabela = doc.querySelector('#saldoDisponivel')?.closest('table.grid.alignRight');
    const item = doc.querySelector('#nfItemDivergenciaKeyProximo');
    if (!form || !tabela || !item?.value || tabela.dataset.bsaAuditReady !== '1') return null;
    try {
      const a = JSON.parse(tabela.dataset.bsaAutoAvaliacao || 'null');
      if (!a || a.contract !== 'bsa-auto-aprovacao-avaliacao' || a.schemaVersion !== 1 ||
          a.itemKey !== `sel:${item.value}` || tabela.dataset.bsaAuditItemKey !== a.itemKey ||
          !a.stamp || a.stamp !== tabela.dataset.bsaAuditStamp ||
          a.conversationId !== (form.querySelector('input[name="conversationId"]')?.value || '') ||
          !['dentro', 'impeditiva', 'inconclusiva'].includes(a.estado) || !Array.isArray(a.tipos)) return null;
      const tipos = [...new Set(a.tipos.filter(t => t === 'comercial' || t === 'fiscal'))];
      if (a.estado === 'impeditiva' ? !tipos.length : tipos.length) return null;
      return { ...a, tipos };
    } catch { return null; }
  }

  function avaliacaoPopupAtual(nota) {
    try {
      if (!janelaNota || janelaNota.closed || janelaNota.name !== NOME_JANELA_UNICA) return null;
      const identidade = JSON.parse(janelaNota.sessionStorage.getItem(CHAVE_IDENTIDADE_JANELA) || 'null');
      if (somenteNumeros(identidade?.nfKey) !== somenteNumeros(nota?.nfKey)) return null;
      const url = new URL(janelaNota.location.href);
      const nfUrl = somenteNumeros(url.searchParams.get('nfKey') || url.searchParams.get('notaFiscalKey'));
      if (nfUrl && nfUrl !== somenteNumeros(nota?.nfKey)) return null;
      return lerAvaliacaoGrade(janelaNota.document);
    } catch { return null; }
  }

  // Classifica somente sinais específicos. "Divergência de itens" sem indicação
  // clara não vira automaticamente valor ou quantidade; pode ser ajustada.
  function tiposDivergenciaPorMotivo(motivo) {
    const tipos = [];
    const texto = normalizarComparacao(motivo);
    // Não confundir ausência de cadastro com ausência de pedido.
    if (/^sem produtos cadastrados:/.test(texto)) {
      return ['sem_produtos_cadastrados'];
    }
    if (/^falha tecnica de pedidos:|^contexto inconsistente:|seguranca: sessao da nf|a selecao automatica de pedidos nao ficou segura/.test(texto)) return [];
    if (/sem pedido|nenhum pedido|itens? nao (?:encontrad|vinculad)|produtos? nao (?:encontrad|vinculad)|itens? sem vinculo|nenhum pedido vinculado|nenhum pedido foi selecionado/.test(texto)) {
      tipos.push('sem_pedido');
    }
    if (/quantidade.{0,30}diverg|diverg.{0,30}quantidade|diferenca.{0,20}quantidade/.test(texto)) {
      tipos.push('quantidade');
    }
    if (/totalizacao divergente|valor.{0,30}diverg|diverg.{0,30}valor|diferenca.{0,20}valor/.test(texto)) {
      tipos.push('valor');
    }
    if (/bloqueio custo\/preco|diferenca entre custo e preco/.test(texto)) {
      tipos.push('custo_preco');
    }
    return tipos;
  }

  function registrarDivergenciaPorMotivo(motivo) {
    if (detectarTelaDoFluxo() === 'divergencia_itens') return;
    for (const tipo of tiposDivergenciaPorMotivo(motivo)) registrarDivergenciaNota(tipo);
  }

  function registrosDoRelatorio() {
    return Object.values(lerRelatorioDivergencias())
      .filter(item => item && item.nfKey && item.statusFinal === 'abortada' && Array.isArray(item.tipos) && item.tipos.length)
      .sort((x, y) => (x.comprador || '').localeCompare(y.comprador || '', 'pt-BR')
        || (x.numero || '').localeCompare(y.numero || '', 'pt-BR', { numeric: true }));
  }

  // 0.5.47 — o aviso nativo informa QUAIS linhas faltaram. O confronto de
  // Compradores é anterior à seleção e serve só para identificar o produto.
  // itemNaoPedido em cache, número do pedido e comprador do pedido não provam a falta.
  function crfLerItensSemPedido() {
    const tabela = document.querySelector('#tabelaItensNaoPedidos');
    if (!tabela) return [];
    const cab = [...tabela.querySelectorAll('thead th')].map(h => normalizarComparacao(h.textContent));
    const pos = re => cab.findIndex(h => re.test(h));
    const desc = pos(/^descricao(?: do produto)?$/);
    const qtd = pos(/^(quantidade|qtde\.?|qtd\.?)$/);
    const gtin = pos(/^(gtin|ean|plu)\b/);
    const ref = pos(/^codigo ref.*fornecedor/);
    const interno = pos(/^(codigo (?:do )?produto|codigo interno|produtokey)$/);
    return [...tabela.querySelectorAll('tbody tr')].map(tr => {
      const cel = n => normalizarTexto(tr.cells[n]?.textContent);
      const valor = cel(qtd);
      // A tela pode trazer 2.0 ou 2,000. A referência do fornecedor e o
      // GTIN/PLU nunca são tratados como código interno da Bluesoft.
      const q = /^\d+(?:[.,]\d+)?$/.test(valor) ? Number(valor.replace(',', '.'))
        : /^\d{1,3}(?:\.\d{3})+,\d+$/.test(valor) ? Number(valor.replace(/\./g, '').replace(',', '.')) : null;
      const codigo = tr.dataset.produtoKey || tr.querySelector('input[name="produtoKey"]')?.value || cel(interno);
      const descricao = cel(desc >= 0 ? desc : !cab.length && tr.cells.length === 6 ? 2 : -1);
      return { descricao, quantidade: Number.isFinite(q) ? q : null, gtin: cel(gtin), referencia: cel(ref),
        codigoTela: codigoCadastroPreValido(codigo) ? String(Number(codigo)) : '' };
    });
  }

  // Leitura sob demanda, no máximo uma vez por fonte no mesmo relatório.
  function crfFontesItensSemPedido() {
    let setores;
    const mapas = [];
    const buscar = (i, nfKey) => {
      if (!mapas[i]) {
        try {
          const m = JSON.parse((i ? sessionStorage : localStorage).getItem(CHAVES_COMPRADORES_PRE_CADASTRO[i]) || 'null');
          mapas[i] = m?.versao === 1 && m.registros ? m.registros : {};
        } catch { mapas[i] = {}; }
      }
      return mapas[i][nfKey];
    };
    return (nfKey, total) => {
      try {
        setores ??= crfCatalogoCusto().linhas;
        // A sessão do popup pode ser uma cópia antiga da consulta. Respeitar
        // inclusive a invalidação explícita da ponte local pelo Compradores.
        const reg = buscar(0, nfKey) ?? buscar(1, nfKey);
        const dados = reg?.dadosItensNf;
        if (reg?.revalidarCompradores || !(reg?.expiraEm > Date.now()) ||
            !Array.isArray(reg.produtoCompradores) || !validarDadosCadastroPre(dados, nfKey) ||
            (total && dados.totalItens !== total) || dados.possuiItemSemCadastro) return null;
        return { setores, produtos: reg.produtoCompradores, itens: dados.itens };
      } catch { return null; }
    };
  }

  function crfExemplosSemPedido(item) {
    // A versão anterior preservava até dois exemplos, sem quantidade ou GTIN.
    // Só recuperar a lista se ela representa integralmente a ocorrência.
    const texto = normalizarTexto(item.crfMotivoContagem || item.motivo);
    const m = texto.match(/A Bluesoft mostrou ([12]) item\(ns\) não encontrado\(s\) no\(s\) pedido\(s\) selecionado\(s\)\. Exemplo: (.+)\.$/i);
    if (!m) return [];
    const lista = m[2].split(' · ').map(descricao => ({ descricao }));
    return lista.length === +m[1] && lista.every(x => x.descricao) ? lista : [];
  }

  function crfResolverItensSemPedido(item, linhas, fontes) {
    const total = item.crfTotalFaturados || item.crfResumoItens?.total || item.crfContagens?.total;
    const base = fontes(item.nfKey, total);
    if (!base || !linhas.length || linhas.length > base.itens.length) return null;
    const nomes = nomesEmComprador(item.comprador);
    // Índice da linha faturada, nunca posição na grade de faltantes.
    const porDescricao = new Map();
    const todos = base.itens.map((x,i) => {
      const desc = normalizarComparacao(x.descricao);
      if (!porDescricao.has(desc)) porDescricao.set(desc, []);
      porDescricao.get(desc).push(i);
      return i;
    });
    const candidatos = linhas.map(l => {
      const desc = normalizarComparacao(l.descricao);
      if (!desc && !l.codigoTela) return [];
      const opcoes = desc ? porDescricao.get(desc) || [] : todos;
      return opcoes.filter(i => {
        const x = base.itens[i];
        if (l.codigoTela && l.codigoTela !== String(Number(x.produtoKey))) return false;
        return l.quantidade == null || (Number.isFinite(x.quantidadeNF) &&
          Math.abs(l.quantidade - x.quantidadeNF) <= 0.000001);
      });
    });
    const porComprador = Object.create(null), global = [], naoAtribuidos = [], confirmados = [];
    const usados = new Set(), usos = new Map();
    for (const opcoes of candidatos) for (const i of opcoes) usos.set(i, (usos.get(i) || 0) + 1);
    for (const [j, l] of linhas.entries()) {
      const opcoes = candidatos[j];
      const codigos = new Set(opcoes.map(i => String(Number(base.itens[i].produtoKey))));
      const codigo = codigos.size === 1 ? [...codigos][0] : '';
      const produtos = codigo ? base.produtos.filter(p => String(p?.codigo) === codigo) : [];
      const p = produtos.length === 1 ? produtos[0] : null;
      const setores = p && !p.revalidar && codigoCadastroPreValido(p.setorKey)
        ? base.setores.filter(s => String(s?.setorKey) === String(p.setorKey)) : [];
      const setor = setores.length === 1 && setores[0].ativo === true ? setores[0] : null;
      const nome = normalizarComparacao(setor?.comprador);
      // Um produto pode vir em duas linhas. Não reivindicar a mesma linha
      // duas vezes, nem decidir por exclusão entre códigos diferentes.
      const conflito = opcoes.some(i => usos.get(i) > opcoes.length);
      const indice = opcoes.find(i => !usados.has(i));
      if (!nome || nome !== normalizarComparacao(p?.comprador) ||
          !nomes.some(n => normalizarComparacao(n) === nome) ||
          indice == null || conflito) {
        naoAtribuidos.push(l);
        continue;
      }
      usados.add(indice);
      const chave = String(indice + 1);
      global.push(chave);
      (porComprador[nome] ??= []).push(chave);
      confirmados.push({ linha: j + 1, codigo, setorKey: String(p.setorKey), comprador: setor.comprador });
    }
    return { total: base.itens.length, grupo: { fonte: 'itens não encontrados na NF', global, porComprador,
      incerto: naoAtribuidos.length > 0, naoAtribuidos, confirmados } };
  }

  function crfAplicarItensSemPedido(item, linhas, fontes) {
    if (!linhas.length) return;
    const resultado = crfResolverItensSemPedido(item, linhas, fontes);
    if (!resultado) return;
    item.crfContagens = { ...item.crfContagens, total: resultado.total,
      grupos: { ...item.crfContagens?.grupos, sem_pedido: resultado.grupo } };
  }

  // CRF 0.5.38: custo pode apresentar o produto principal, enquanto a NF
  // apresenta a caixa. A relação serve apenas para contagem/atribuição.
  // Nunca altera vínculo, quantidade, aprovação ou a trava do romaneio.
  function crfCodigoCustoParaContagem(i,b,dados,reg,r) {
    const p=String(i.produtoKey||'');
    if(!codigoCadastroPreValido(p))return null;
    const linhas=dados.itens;
    const ps=Array.isArray(reg.produtoCompradores)?reg.produtoCompradores:[];
    const provas=Array.isArray(r.selecao?.provas)?r.selecao.provas:[];
    const candidatos=linhas.filter(x=>{
      const k=String(x.produtoKey||'');
      if(!codigoCadastroPreValido(k)||x.semCadastro!==false)return false;
      if(k===p)return true;
      const rel=ps.filter(y=>String(y.codigo)===k);
      return (rel.length===1&&String(rel[0].produtoPrincipalKey||'')===p)||
        provas.some(pr=>String(pr.produtoOrigemPedido)===p&&String(pr.produtoPedido)===k&&String(pr.produtoKey)===k);
    });
    if(candidatos.length>1)return null; // produto principal com várias linhas possíveis
    if(candidatos.length===1){
      const k=String(candidatos[0].produtoKey);
      // Nas NFs com várias linhas, só usar equivalência se os demais
      // produtos também tiverem identidade principal conhecida; caso contrário
      // não sabemos se existe outra caixa do mesmo principal.
      if(k!==p&&linhas.length>1&&linhas.some(x=>{
        if(x.semCadastro!==false)return true;
        const regp=ps.filter(y=>String(y.codigo)===String(x.produtoKey));
        return regp.length!==1||!codigoCadastroPreValido(regp[0].produtoPrincipalKey);
      }))return null;
      return k;
    }
    // Pedido único não consulta catálogo. Em NF de uma única linha, uma única
    // ocorrência nativa de custo com a mesma descrição comprova 1/1, sem
    // presumir equivalência comercial ou conversão de embalagem.
    if(linhas.length===1&&b.itens.length===1&&linhas[0].semCadastro===false&&
      codigoCadastroPreValido(linhas[0].produtoKey)&&normalizarComparacao(i.descricao)&&
      normalizarComparacao(i.descricao)===normalizarComparacao(linhas[0].descricao)&&
      (r.totalFaturados==null||r.totalFaturados===1))return String(linhas[0].produtoKey);
    return null;
  }

  function crfContagensLegadas(nota,r) {
    try {
      const mapa=JSON.parse(localStorage.getItem('bsa:compradores-por-nf:local:v2')||'null');
      const reg=mapa?.registros?.[r.nfKey];
      const dados=reg?.dadosItensNf, validado=validarDadosCadastroPre(dados,r.nfKey);
      const setores=JSON.parse(localStorage.getItem('crf:compradores:setores:v1')||'null');
      if(!validado||!(reg.expiraEm>Date.now())||setores?.v!==1||Date.now()-setores.coletadoEm>=3600000||Date.now()<setores.coletadoEm)return null;
      const grupos={};
      for(const b of r.bloqueios){
        const g=grupos[b.tipo]||(grupos[b.tipo]={global:[],porComprador:{},incerto:false});
        if(!b.itens?.length){g.incerto=true;continue;}
        for(const i of b.itens){
          let p=String(i.produtoKey||'');
          if(b.tipo==='custo_preco'){
            p=crfCodigoCustoParaContagem(i,b,dados,reg,r);
            if(!p){g.incerto=true;continue;}
          }
          const linhas=dados.itens.filter(x=>String(x.produtoKey)===p);
          const ps=(reg.produtoCompradores||[]).filter(x=>String(x.codigo)===p);
          if(linhas.length!==1||ps.length!==1){g.incerto=true;continue;}
          const n=normalizarComparacao(ps[0].comprador);
          if(!nomesEmComprador(nota.comprador).some(x=>normalizarComparacao(x)===n)||!setores.linhas.some(x=>x.ativo===true&&String(x.setorKey)===String(ps[0].setorKey)&&normalizarComparacao(x.comprador)===n)){g.incerto=true;continue;}
          const k=String(linhas[0].indice); if(!g.global.includes(k))g.global.push(k);
          const arr=g.porComprador[n]||(g.porComprador[n]=[]);if(!arr.includes(k))arr.push(k);
        }
      }
      return {total:validado.total,grupos};
    }catch(_){return null;}
  }

  // CRF 0.5.42 — evidência de custo capturada na própria execução, não no cache da NF.
  function crfContagens(nota,r) {
    const legado=crfContagensLegadas(nota,r);
    const blocos=r.bloqueios.filter(b=>b.tipo==='custo_preco');
    if(!blocos.some(b=>b.itens?.some(i=>Object.hasOwn(i,'atribuicaoCusto'))))return legado;
    const g={global:[],porComprador:{},incerto:false,naoAtribuidos:[],fonte:'confronto e cadastro do produto na execução'};
    const totais=new Set();
    if(Number.isSafeInteger(r.totalFaturados)&&r.totalFaturados>0)totais.add(r.totalFaturados);
    const linhas=new Map(), pendentes=new Map();
    for(const b of blocos)for(const i of b.itens||[]){
      const a=i.atribuicaoCusto;
      const chave=JSON.stringify([i.produtoKey,normalizarComparacao(i.descricao)]);
      if(a?.ok===true&&String(a.nfKey)===String(r.nfKey)&&Number.isSafeInteger(a.total)&&a.total>0&&Number.isSafeInteger(a.indice)&&a.indice>0&&a.indice<=a.total&&codigoCadastroPreValido(a.produtoNf)&&normalizarComparacao(a.comprador)&&nomesEmComprador(nota.comprador).some(n=>normalizarComparacao(n)===normalizarComparacao(a.comprador))){
        totais.add(a.total);
        const k=String(a.indice), anterior=linhas.get(k);
        if(anterior&&!anterior.conflito&&(anterior.chave!==chave||anterior.a.produtoNf!==a.produtoNf||normalizarComparacao(anterior.a.comprador)!==normalizarComparacao(a.comprador))) {
          pendentes.set(anterior.chave,anterior.i);pendentes.set(chave,i);linhas.set(k,{conflito:true});
        }else if(anterior?.conflito){pendentes.set(chave,i);}
        else linhas.set(k,{chave,a,i});
      }else pendentes.set(chave,i);
    }
    const total=totais.size===1?[...totais][0]:null;
    for(const [k,l] of linhas){
      if(l.conflito)continue;
      if(!total||pendentes.has(l.chave)){pendentes.set(l.chave,l.i);continue;}
      g.global.push(k);const n=normalizarComparacao(l.a.comprador);(g.porComprador[n]||=[]).push(k);
    }
    g.naoAtribuidos=[...pendentes.values()].map(i=>({codigo:i.produtoKey,descricao:i.descricao,motivo:i.atribuicaoCusto?.motivo||'Identidade/contagem não confirmada'}));
    g.incerto=g.naoAtribuidos.length>0||!total;
    return {total:total||legado?.total||null,grupos:{...legado?.grupos,custo_preco:g}};
  }

  // CRF: contagem por linha faturada, inclusive nos abortos nativos sem varredura.
  function crfNumeroRelatorio(item) {
    return numeroNfDaChaveAcesso(item.chaveAcesso) || String(item.numero || item.nfKey).trim().replace(/^(\d+)\s*[-–—]\s*\d+$/, '$1');
  }
  function crfTotalRelatorio(item) {
    const salvo = item.crfTotalFaturados || item.crfResumoItens?.total || item.crfContagens?.total;
    if (Number.isSafeInteger(salvo) && salvo > 0) return salvo;
    // O cache do comprador é prova da quantidade de linhas, não de saldo/vínculo.
    const totais = [];
    for (const [i, chave] of CHAVES_COMPRADORES_PRE_CADASTRO.entries()) {
      try {
        const mapa = JSON.parse((i === 0 ? localStorage : sessionStorage).getItem(chave) || 'null');
        const reg = mapa?.registros?.[item.nfKey];
        if (mapa?.versao !== 1 || !reg || !(reg.expiraEm > Date.now())) continue;
        const a = validarDadosCadastroPre(reg.dadosItensNf, item.nfKey);
        if (a) totais.push(a.total);
      } catch (_) {}
    }
    return totais.length && new Set(totais).size === 1 ? totais[0] : null;
  }
  function crfResumoItensRelatorio(item) {
    // Apenas motivos inequívocos do próprio fluxo. Não converter contagem de pedidos em itens.
    const motivo = normalizarComparacao(item.crfMotivoContagem || item.motivo || '').replace(/^resultado automatico abortada: /,'');
    const total = crfTotalRelatorio(item);
    // CRF 0.5.39: a recuperação confirmou a rejeição do único pedido e o retorno sem vínculo.
    // A contagem é da NF inteira, não da quantidade de pedidos ou de linhas do erro.
    const pedidoUnicoRejeitado = /^correcao de pedidos: sem pedido: unico pedido disponivel \(\d+\) ja rejeitado pela bluesoft por itens nao encontrados(?:[.!]|$)/.test(motivo);
    const inteiro = pedidoUnicoRejeitado || /^(?:a bluesoft chegou em .*nao apresentou nenhum pedido vinculado ou disponivel para tentar vinculo|correcao de pedidos: sem pedido: nenhum pedido foi encontrado pela bluesoft apos a recuperacao|nf sem pedido de bonificacao|sem pedido: nenhum pedido foi encontrado pela bluesoft apos buscar pedidos disponiveis[.!]?$)/.test(motivo);
    const semCompativel = /^sem pedido compativel: \d+\/\d+ pedidos elegiveis consultados sem falhas e sem correspondencia com saldo positivo/.test(motivo);
    const faltantes = motivo.match(/a bluesoft mostrou (\d+) item\(ns\) nao encontrado\(s\) no\(s\) pedido\(s\) selecionado\(s\)/);
    const cadastro = motivo.match(/^sem produtos cadastrados: (\d+)\/(\d+) item\(ns\) faturado\(s\)/);
    const g = item.crfContagens?.grupos || {};
    const resumo = {total, semPedido:null, semCadastro:null, semCompativel, pedidoUnicoRejeitado};
    if (cadastro && +cadastro[1] > 0 && +cadastro[1] <= +cadastro[2] && (!total || total === +cadastro[2])) {
      resumo.total = +cadastro[2]; resumo.semCadastro = +cadastro[1];
    }
    if (total) {
      if (inteiro || semCompativel) resumo.semPedido = total;
      else if (item.crfItensSemPedido?.length && item.crfItensSemPedido.length <= total) resumo.semPedido = item.crfItensSemPedido.length;
      else if (faltantes && +faltantes[1] > 0 && +faltantes[1] <= total) resumo.semPedido = +faltantes[1];
      else if (item.crfResumoItens?.total === total && Number.isSafeInteger(item.crfResumoItens.semPedido)
          && item.crfResumoItens.semPedido > 0 && item.crfResumoItens.semPedido <= total) resumo.semPedido = item.crfResumoItens.semPedido;
      else if (g.sem_pedido && !g.sem_pedido.incerto && g.sem_pedido.global?.length === total) resumo.semPedido = total;
    }
    return resumo;
  }
  // Uma única distribuição alimenta o seletor, a lista e o texto copiado.
  // Uma divergência de outro tipo continua com os seus próprios destinatários.
  function crfDistribuirRelatorio(registros = registrosDoRelatorio()) {
    const porNome = new Map(), todos = [], pedidosPendentes = [], custosPendentes = [];
    const fontes = crfFontesItensSemPedido();
    for (const original of registros) {
      const item = { ...original }; // a recuperação de registros antigos não altera o histórico
      const nomes = new Map(nomesEmComprador(item.comprador).map(nome => [normalizarComparacao(nome), nome]));
      const numero = crfNumeroRelatorio(item);
      const anterior = item.crfContagens?.grupos?.sem_pedido;
      if (nomes.size > 1 && item.tipos.includes('sem_pedido') && (!anterior || (anterior.incerto && !anterior.global?.length))) {
        const linhas = item.crfItensSemPedido || crfExemplosSemPedido(item);
        if (linhas.length && linhas.length !== item.crfTotalFaturados) crfAplicarItensSemPedido(item, linhas, fontes);
      }
      const c = item.crfContagens, resumo = crfResumoItensRelatorio(item);
      const destinos = new Map();
      let pendente = false, opcoesFaltante = null;
      const incluir = (n, tipo, texto) => {
        if (!destinos.has(n)) destinos.set(n, new Map());
        destinos.get(n).set(tipo, texto);
      };
      for (const tipo of new Set(item.tipos)) {
        const label = TIPOS_DIVERGENCIA[tipo];
        if (!label) continue;
        const g = c?.grupos?.[tipo];
        if (tipo === 'sem_pedido' || tipo === 'sem_pedido_bonificacao') {
          const sufixo = tipo === 'sem_pedido_bonificacao' ? ' de bonificação' : '';
          const unico = resumo.pedidoUnicoRejeitado && tipo === 'sem_pedido';
          const inteira = unico || (resumo.total && resumo.semPedido === resumo.total && !c?.grupos?.sem_saldo?.global?.length);
          const titulo = 'Produtos sem pedido' + sufixo;
          const contar = (q, t) => q && t ? ' (' + q + '/' + t + ')' : ' (contagem a conferir)';
          if (inteira && nomes.size) {
            const texto = 'NF inteira sem pedido' + sufixo + (resumo.semCompativel ? ' compatível' : '')
              + (resumo.total ? contar(resumo.total, resumo.total) : ' (100%, total de itens a conferir)');
            for (const n of nomes.keys()) incluir(n, tipo, texto);
            continue;
          }
          const total = resumo.total;
          const indices = new Set();
          let consistente = !!g && !!total && c.total === total;
          const quantidades = new Map();
          for (const [n, lista] of Object.entries(g?.porComprador || {})) {
            if (!nomes.has(n) || !Array.isArray(lista)) { consistente = false; break; }
            for (const k of lista) {
              const i = Number(k);
              if (!Number.isSafeInteger(i) || i < 1 || i > total || indices.has(i)) consistente = false;
              indices.add(i);
            }
            if (lista.length) quantidades.set(n, lista.length);
          }
          if (!Array.isArray(g?.global) || indices.size !== g.global.length || !g.global.every(k => indices.has(Number(k))) ||
              (resumo.semPedido && indices.size > resumo.semPedido)) consistente = false;
          if (tipo === 'sem_pedido' && nomes.size > 1 && total > 1 && resumo.semPedido === 1) {
            const manual = normalizarComparacao(item.crfCompradorFaltanteManual);
            if (nomes.has(manual) || !consistente || !indices.size) opcoesFaltante = [...nomes.values()];
            if (nomes.has(manual)) {
              incluir(manual, tipo, titulo + contar(1, total));
              continue;
            }
          }
          if (consistente) {
            for (const [n, q] of quantidades) incluir(n, tipo, titulo + contar(q, total));
          }
          const confirmadas = consistente ? indices.size : 0;
          const faltam = resumo.semPedido ? resumo.semPedido - confirmadas : null;
          if (confirmadas && (faltam === 0 || (faltam == null && !g.incerto))) continue;
          if (nomes.size === 1) {
            // Com um único responsável na nota, manter a contagem global conhecida.
            incluir(nomes.keys().next().value, tipo, titulo + contar(resumo.semPedido, total));
            continue;
          }
          // Com mais de um comprador nunca divulgar o total parcial para todos.
          // Somente as linhas sem destino ficam nesta seção do relatório geral.
          pendente = true;
          const incertos = consistente && g.naoAtribuidos?.length ? g.naoAtribuidos
            : !confirmadas ? (item.crfItensSemPedido || crfExemplosSemPedido(item)) : [];
          const detalhes = incertos.map(x => x.descricao || x.gtin || x.referencia).filter(Boolean);
          pedidosPendentes.push('NF nº ' + numero + ' - ' + titulo + contar(faltam, total)
            + (detalhes.length ? ' · ' + detalhes.join(' · ') : ''));
          continue;
        }
        const custo = tipo === 'custo_preco' && g?.fonte === 'confronto e cadastro do produto na execução';
        if (custo && g.incerto) {
          pendente = true;
          const itens = g.naoAtribuidos || [];
          custosPendentes.push('NF nº ' + numero + ' - Bloqueio de custo/preço (atribuição a conferir'
            + (itens.length ? ' · ' + itens.map(x => x.codigo + ' - ' + x.descricao).join(' · ') : '') + ')');
        }
        for (const n of nomes.keys()) {
          if (tipo === 'sem_produtos_cadastrados' && resumo.semCadastro) {
            incluir(n, tipo, 'Produtos sem cadastro (' + resumo.semCadastro + ')');
          } else if (!g) incluir(n, tipo, label);
          else if (g.incerto && !custo) incluir(n, tipo, label + ' (atribuição/contagem a conferir)');
          else {
            const qtd = g.porComprador?.[n]?.length || 0;
            if (qtd && c.total) incluir(n, tipo, label + ' (' + qtd + '/' + c.total + ')');
          }
        }
      }
      const destinatarios = [];
      for (const [n, tipos] of destinos) {
        const nome = nomes.get(n);
        destinatarios.push(nome);
        if (!porNome.has(n)) porNome.set(n, { nome, itens: [], linhas: [] });
        const bloco = porNome.get(n);
        bloco.itens.push({ ...item, comprador: nome, tiposVisiveis: [...tipos.keys()] });
        bloco.linhas.push('NF nº ' + numero + ' - ' + [...tipos.values()].join(' / '));
      }
      if (pendente) destinatarios.push('Comprador a conferir');
      todos.push({ ...item, opcoesFaltante, comprador: destinatarios.join(', ') });
    }
    const nomes = [...porNome.values()].map(b => b.nome).sort((a,b) => a.localeCompare(b, 'pt-BR'));
    return { todos, porNome, nomes, pedidosPendentes, custosPendentes };
  }

  function registrosDoCompradorRelatorio(comprador, visao = crfDistribuirRelatorio()) {
    return comprador === '__todos__' ? visao.todos : visao.porNome.get(normalizarComparacao(comprador))?.itens || [];
  }

  function textoRelatorioWhatsApp(comprador, visao = crfDistribuirRelatorio()) {
    const todos = comprador === '__todos__';
    const grupos = [];
    for (const nome of todos ? visao.nomes : [comprador]) {
      const bloco = visao.porNome.get(normalizarComparacao(nome));
      if (bloco) grupos.push('*Divergências - ' + bloco.nome + '*\n' + bloco.linhas.join('\n'));
    }
    if (todos && visao.pedidosPendentes.length) {
      grupos.push('*Comprador a conferir*\n' + visao.pedidosPendentes.join('\n'));
    }
    if (todos && visao.custosPendentes.length) {
      grupos.push('*Bloqueios de custo/preço sem atribuição confirmada*\n' + visao.custosPendentes.join('\n'));
    }
    return grupos.join('\n\n');
  }

  // Correção opcional e local para UMA falta sem vínculo seguro. Nunca troca
  // os compradores da fila, os demais tipos da NF ou o cadastro do produto.
  function crfEscolherCompradorFaltante(campo) {
    const registros = lerRelatorioDivergencias();
    const nf = campo.dataset.rlnFaltante;
    const item = registros[nf];
    if (!item || String(item.finalizadaEm || '') !== campo.dataset.fim ||
        item.statusFinal !== 'abortada' || !item.tipos?.includes('sem_pedido')) return atualizarFiltrosERelatorio();
    const atual = crfDistribuirRelatorio([item]).todos[0];
    if (!atual?.opcoesFaltante || (campo.value && !atual.opcoesFaltante.includes(campo.value))) {
      atualizarFiltrosERelatorio();
      return;
    }
    if (campo.value) item.crfCompradorFaltanteManual = campo.value;
    else delete item.crfCompradorFaltanteManual;
    gravarRelatorioDivergencias(registros);
  }

  function crfCampoCompradorFaltante(item) {
    if (!item.opcoesFaltante) return '';
    const l = (item.crfItensSemPedido || crfExemplosSemPedido(item))[0];
    const produto = [l?.descricao, l?.gtin && 'GTIN/PLU ' + l.gtin, l?.referencia && 'Ref. ' + l.referencia]
      .filter(Boolean).join(' · ');
    const opcoes = item.opcoesFaltante.map(nome =>
      '<option value="' + escaparHtml(nome) + '"' + (nome === item.crfCompradorFaltanteManual ? ' selected' : '')
      + '>' + escaparHtml(nome) + '</option>').join('');
    return '<label style="grid-column:1/-1;font-size:10px;color:#854d0e">Comprador do item sem pedido'
      + (produto ? ' · ' + escaparHtml(produto) : '')
      + '<select data-rln-faltante="' + escaparHtml(item.nfKey) + '" data-fim="' + escaparHtml(item.finalizadaEm || '')
      + '" title="Escolha local para esta divergência. Volte a Automático para desfazer.">'
      + '<option value="">Automático · a conferir</option>' + opcoes + '</select></label>';
  }

  function alterarTipoDivergencia(nfKey, tipo) {
    if (!Object.hasOwn(TIPOS_DIVERGENCIA, tipo)) return;
    const registros = lerRelatorioDivergencias();
    if (!registros[nfKey]) return;
    registros[nfKey] = { ...registros[nfKey], tipos: [tipo], atualizadoEm: Date.now() };
    if (tipo !== 'sem_pedido') delete registros[nfKey].crfCompradorFaltanteManual;
    gravarRelatorioDivergencias(registros);
  }

  function excluirDivergencia(nfKey) {
    const registros = lerRelatorioDivergencias();
    delete registros[nfKey];
    gravarRelatorioDivergencias(registros);
  }

  function limparRelatorioDivergencias() {
    if (!registrosDoRelatorio().length) return;
    if (!window.confirm('Apagar apenas os registros locais de divergências? Isso não altera o lançamento, o Firebase ou as NFs na Bluesoft.')) return;
    localStorage.setItem(CHAVE_RELATORIO_DIVERGENCIAS, '{}');
    atualizarPainel();
  }

  async function copiarRelatorioWhatsApp() {
    const comprador = painel?.querySelector('[data-rln="relatorio-comprador"]')?.value || '__todos__';
    const texto = textoRelatorioWhatsApp(comprador);
    if (!texto) {
      alertaDoRobo('Nenhuma divergência registrada para este comprador.');
      return;
    }
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(texto);
      else {
        const campo = painel?.querySelector('[data-rln="relatorio-preview"]');
        if (!campo) throw new Error('Campo de cópia indisponível');
        campo.value = texto;
        campo.focus(); campo.select();
        if (!document.execCommand('copy')) throw new Error('Cópia não autorizada pelo navegador');
      }
      alertaDoRobo('Resumo copiado! Agora é só colar na conversa do comprador no WhatsApp.');
    } catch {
      alertaDoRobo('Não foi possível copiar automaticamente. Selecione e copie o texto de prévia manualmente.');
    }
  }

  function dadosDaLinha(linha, comprador) {
    const nfKey = nfKeyDaLinha(linha);
    return {
      nfKey,
      linhaId: linha.id || '',
      comprador,
      nota: normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent),
      remetente: normalizarTexto(linha.querySelector('.coluna-remetente')?.textContent),
      cnpj: normalizarTexto(linha.querySelector('.coluna-cpf-cnpj')?.textContent),
      loja: normalizarTexto(linha.querySelector('.coluna-loja')?.textContent),
      valor: normalizarTexto(linha.querySelector('.coluna-valor')?.textContent),
      status: 'pendente',
      detalheStatus: '',
    };
  }

  function obterResumoDaGrade() {
    const linhas = linhasDaConsulta();
    const notas = [];
    const vistos = new Set();
    let aguardandoComprador = 0;
    let semComprador = 0;
    let canceladas = 0;

    for (const linha of linhas) {
      if (estadoDaLinhaConsultaJson(linha).canceladaSefaz) { canceladas++; continue; }
      const comprador = compradorDaLinha(linha);
      if (!comprador.pronto) {
        aguardandoComprador += 1;
        continue;
      }
      if (!comprador.nome) {
        semComprador += 1;
        continue;
      }

      const nota = dadosDaLinha(linha, comprador.nome);
      if (!nota.nfKey || vistos.has(nota.nfKey)) continue;
      vistos.add(nota.nfKey);
      notas.push(nota);
    }

    return {
      totalLinhas: linhas.length,
      notas,
      aguardandoComprador,
      semComprador,
      canceladas,
    };
  }

  function mapearFila() {
    if (paginaAtual() !== 'consulta') {
      alertaDoRobo('O mapeamento deve ser feito na tela principal da consulta de NF-e.');
      return;
    }

    const estadoAtual = lerEstado();
    if (estadoAtual.executando && estadoAtual.indiceAtual < estadoAtual.fila.length) {
      alertaDoRobo('Pause ou conclua a fila atual antes de mapear novamente.');
      return;
    }

    if (!catalogoAtivoCrf()) { alertaDoRobo('Catálogo CRF indisponível ou vencido. Atualize S no Compradores v2.9.0 antes de mapear.'); return; }
    const resumo = obterResumoDaGrade();
    const verificadas = lerNotasVerificadas();
    const notasNovas = resumo.notas.filter((nota) => !verificadas.has(somenteNumeros(nota.nfKey)));
    const jaVerificadasIgnoradas = resumo.notas.length - notasNovas.length;
    const fila = notasNovas.filter(nota => compradorEstaSelecionado(nota.comprador));
    const foraDaSelecao = notasNovas.length - fila.length;

    const detalhes = [
      `${fila.length} nota(s) nova(s) mapeada(s)`,
      jaVerificadasIgnoradas ? `${jaVerificadasIgnoradas} já verificada(s) ignorada(s)` : '',
      foraDaSelecao ? `${foraDaSelecao} fora da seleção ou exclusivamente de compradores ignorados` : '',
      resumo.canceladas ? `${resumo.canceladas} cancelada(s) ignorada(s)` : '',
      resumo.semComprador ? `${resumo.semComprador} sem comprador ignorada(s)` : '',
      resumo.aguardandoComprador ? `${resumo.aguardandoComprador} ainda aguardando a outra extensão` : '',
    ].filter(Boolean).join(' • ');

    salvarEstado({
      ...ESTADO_INICIAL,
      fila,
      modoFila: 'grade',
      etapa: fila.length ? 'fila_mapeada' : 'sem_notas_elegiveis',
      mensagem: detalhes || 'Nenhuma nota com comprador foi encontrada.',
    });
    registrar(detalhes || 'Nenhuma nota com comprador foi encontrada.', fila.length ? 'sucesso' : 'aviso');

    if (!fila.length && resumo.aguardandoComprador) {
      alertaDoRobo(
        'A extensão dos compradores ainda não terminou. Aguarde os nomes aparecerem na última coluna e clique em “Mapear” novamente.',
      );
    }
  }

  // =====================================================
  // FILA JSON DE CHAVES
  // Use Ctrl + F e procure por: FILA JSON DE CHAVES
  //
  // JSON -> chave -> campo Chave NF-e -> Enter -> aguarda consulta ->
  // aguarda comprador -> resolve nfKey -> entrega para o fluxo antigo.
  // =====================================================

  function numeroNfDaChaveAcesso(chave) {
    const limpa = somenteNumeros(chave);
    if (limpa.length !== 44) return '';
    return limpa.slice(25, 34).replace(/^0+(?=\d)/, '');
  }

  function cnpjDaChaveAcesso(chave) {
    const limpa = somenteNumeros(chave);
    return limpa.length === 44 ? limpa.slice(6, 20) : '';
  }

  function normalizarItemJsonChave(item, indice) {
    const objeto = item && typeof item === 'object' && !Array.isArray(item)
      ? item
      : { chaveAcesso: item };

    const chaveAcesso = somenteNumeros(
      objeto.chaveAcesso
      ?? objeto.chave
      ?? objeto.accessKey
      ?? objeto.nfeKey
      ?? '',
    );

    if (chaveAcesso.length !== 44) return null;

    return {
      nfKey: '',
      chaveAcesso,
      chamadoId: normalizarTexto(objeto.chamadoId || ''),
      nota: normalizarTexto(
        objeto.numeroNf
        || objeto.numeroNF
        || objeto.nota
        || numeroNfDaChaveAcesso(chaveAcesso),
      ),
      numeroNfOrigem: normalizarTexto(
        objeto.numeroNf
        || objeto.numeroNF
        || numeroNfDaChaveAcesso(chaveAcesso),
      ),
      fornecedorOrigem: normalizarTexto(objeto.fornecedor || ''),
      representanteOrigem: normalizarTexto(objeto.representante || ''),
      atendenteOrigem: normalizarTexto(objeto.atendente || ''),
      competenciaOrigem: normalizarTexto(objeto.competencia || ''),
      chamadosIdsOrigem: Array.isArray(objeto.chamadosIds)
        ? objeto.chamadosIds.map((id) => normalizarTexto(id)).filter(Boolean)
        : [],
      statusOrigem: normalizarTexto(objeto.status || ''),
      comprador: '',
      remetente: '',
      cnpj: '',
      loja: '',
      valor: '',
      status: 'pendente_pesquisa',
      detalheStatus: `Aguardando pesquisa da chave ${indice + 1}.`,
      origemFila: 'json_chaves',
    };
  }

  function extrairItensDoJsonDeChaves(textoBruto) {
    const texto = String(textoBruto ?? '').trim();
    if (!texto) throw new Error('Cole o JSON copiado do InfraDesk.');

    let candidatos = [];
    let origem = null;

    try {
      origem = JSON.parse(texto);
      if (Array.isArray(origem)) candidatos = origem;
      else if (Array.isArray(origem?.chaves)) candidatos = origem.chaves;
      else if (origem && typeof origem === 'object') candidatos = [origem];
    } catch {
      candidatos = (texto.match(/\d{44}/g) || []).map((chaveAcesso) => ({ chaveAcesso }));
    }

    const vistos = new Set();
    const fila = [];
    let invalidas = 0;
    let duplicadas = 0;

    candidatos.forEach((item, indice) => {
      const pronto = normalizarItemJsonChave(item, indice);
      if (!pronto) {
        invalidas += 1;
        return;
      }
      if (vistos.has(pronto.chaveAcesso)) {
        duplicadas += 1;
        return;
      }
      vistos.add(pronto.chaveAcesso);
      fila.push(pronto);
    });

    return { fila, invalidas, duplicadas, totalRecebido: candidatos.length, origem };
  }

  function modoExecucaoDoJson(origem) {
    const textoModo = normalizarComparacao(
      [
        origem?.modo,
        origem?.acao,
        origem?.modoExecucao,
        origem?.tipo,
      ].filter(Boolean).join(' ')
    );

    // Frases como "Somente consultar — NÃO lançar" têm precedência.
    if (/somente consult|nao lanc|sem lanc/.test(textoModo)) return 'consulta';
    // "Consultar e lançar" é lançamento, não apenas consulta.
    if (/lanc|receber/.test(textoModo)) return 'lancar';
    if (/consult/.test(textoModo)) return 'consulta';

    const seletor = painel?.querySelector(
      '[data-rln="modo-json"]'
    );

    return seletor?.value === 'lancar'
      ? 'lancar'
      : 'consulta';
  }

  function carregarFilaJsonDeChaves(textoBruto) {
    if (paginaAtual() !== 'consulta') {
      alertaDoRobo('A fila JSON deve ser carregada na tela principal da consulta de NF-e.');
      return;
    }

    const estadoAtual = lerEstado();
    if (estadoAtual.executando && estadoAtual.indiceAtual < estadoAtual.fila.length) {
      alertaDoRobo('Termine a fila atual ou use “Limpar controle” antes de carregar outro JSON.');
      return;
    }

    let importacao;
    try {
      importacao = extrairItensDoJsonDeChaves(textoBruto);
    } catch (erro) {
      alertaDoRobo(`Não consegui ler a fila: ${normalizarTexto(erro?.message || erro)}`);
      return;
    }

    if (!importacao.fila.length) {
      alertaDoRobo('Não encontrei nenhuma chave válida de 44 dígitos no conteúdo informado.');
      return;
    }

    const modoExecucao = modoExecucaoDoJson(importacao.origem);
    const verificadas = lerChavesJsonVerificadas(modoExecucao);
    const filaNova = importacao.fila.filter(item => !verificadas.has(item.chaveAcesso));
    const puladasPorMemoria = importacao.fila.length - filaNova.length;
    const detalhes = [
      `${filaNova.length} chave(s) nova(s) carregada(s)`,
      puladasPorMemoria ? `${puladasPorMemoria} já testada(s) ignorada(s) ANTES da pesquisa` : '',
      importacao.duplicadas ? `${importacao.duplicadas} duplicada(s) removida(s)` : '',
      importacao.invalidas ? `${importacao.invalidas} inválida(s) ignorada(s)` : '',
    ].filter(Boolean).join(' • ');

    const nomeModo = modoExecucao === 'consulta'
      ? 'SOMENTE CONSULTA' : 'CONSULTAR E LANÇAR';

    salvarEstado({
      ...ESTADO_INICIAL,
      fila: filaNova,
      modoFila: 'chaves_json',
      modoExecucao,
      etapa: filaNova.length ? 'fila_mapeada' : 'sem_notas_elegiveis',
      mensagem: filaNova.length
        ? `${detalhes}. Modo ${nomeModo}. Clique em “${modoExecucao === 'consulta' ? 'Iniciar consultas' : 'Iniciar fila'}”.`
        : `${detalhes}. Nenhuma nota nova para este modo; nenhuma pesquisa será realizada.`,
    });

    const seletorModo =
      painel?.querySelector('[data-rln="modo-json"]');

    if (seletorModo) {
      seletorModo.value = modoExecucao;
    }

    registrar(
      `${detalhes}. JSON carregado em modo ${nomeModo}.`,
      'sucesso'
    );
  }

  async function colarECarregarFilaJson() {
    if (!navigator.clipboard?.readText) {
      alertaDoRobo('Cole o JSON manualmente na caixa e clique em “Carregar JSON digitado”.');
      return;
    }

    try {
      const texto = await navigator.clipboard.readText();
      const campo = painel?.querySelector('[data-rln="json-fila"]');
      if (campo) campo.value = texto;
      carregarFilaJsonDeChaves(texto);
    } catch (erro) {
      alertaDoRobo(
        `Não consegui ler a área de transferência. Cole o JSON manualmente. Detalhe: ${normalizarTexto(erro?.message || erro)}`,
      );
    }
  }

  // =====================================================
  // MODO JSON CONSULTA — NÃO LANÇA
  // Use Ctrl + F e procure por: MODO JSON CONSULTA
  // =====================================================
  function numeroCargaDaLinhaConsultaJson(linha) {
    if (!linha) return 0;

    const html = String(linha.outerHTML || '');

    const match = html.match(
      /visualizarNotaFiscal\s*\(\s*['"]?(\d+)['"]?\s*,\s*(?:true|false)\s*,\s*(?:true|false)\s*,\s*['"]?(\d+)['"]?/i
    );

    return Number(match?.[2] || 0);
  }

  function estadoDaLinhaConsultaJson(linha) {
    if (!linha) {
      return {
        notaFechada: false,
        canceladaSefaz: false,
        recebimentoConfirmado: false,
        estadoRecebimentoDerivado: 'desconhecido',
        statusRecebimento: '',
      };
    }

    const elementos = Array.from(
      linha.querySelectorAll(
        '[title], img[alt], img[src]'
      )
    );

    const textos = elementos.map((elemento) =>
      normalizarComparacao(
        [
          elemento.getAttribute?.('title'),
          elemento.getAttribute?.('alt'),
          elemento.getAttribute?.('src'),
          elemento.getAttribute?.('normalicon'),
        ].filter(Boolean).join(' ')
      )
    );

    const notaFechada = elementos.some(
      (elemento, indice) => {
        const texto = textos[indice] || '';
        const src = String(
          elemento.getAttribute?.('src') || ''
        );

        return (
          texto.includes('nota fiscal fechada') ||
          /(?:^|\/)lock\.png(?:\?|$)/i.test(src)
        );
      }
    );

    // CANCELADA NA CONSULTA
    // A Bluesoft pode indicar cancelamento sem escrever "SEFAZ".
    // Exemplo real:
    // status_nota_fiscal_cancelada.png / title="Nota fiscal cancelada".
    // Mantemos o nome canceladaSefaz por compatibilidade com o JSON/Firebase
    // já usado pelo robô, mas a detecção abaixo cobre qualquer NF cancelada.
    const canceladaSefaz =
      cancelamentoCacheCrf(nfKeyDaLinha(linha)) || elementos.some((elemento, indice) => {
        const texto = textos[indice] || '';
        const src = String(
          elemento.getAttribute?.('src') ||
          elemento.getAttribute?.('normalicon') ||
          ''
        );

        return (
          (texto.includes('cancelada') && texto.includes('sefaz')) ||
          texto.includes('nota fiscal cancelada') ||
          /status_nota_fiscal_cancelada\.png(?:\?|$)/i.test(src)
        );
      });

    const recebimentoConfirmado =
      notaFechada &&
      !canceladaSefaz;

    let estadoRecebimentoDerivado =
      'pendente';

    if (canceladaSefaz) {
      estadoRecebimentoDerivado =
        'cancelada_sefaz';
    } else if (recebimentoConfirmado) {
      estadoRecebimentoDerivado =
        'recebida';
    }

    let statusRecebimento = '';

    if (notaFechada) {
      statusRecebimento =
        canceladaSefaz
          ? 'Nota fiscal fechada - cancelada na SEFAZ'
          : 'Nota fiscal fechada';
    } else if (canceladaSefaz) {
      statusRecebimento =
        'Cancelada na SEFAZ';
    } else {
      const areaStatus =
        linha.querySelector(
          '[onclick*="alterarStatusDeRecebimento"]'
        );

      const elementoComTitulo =
        areaStatus?.querySelector(
          '[title*="Status do recebimento"]'
        ) ||
        areaStatus?.querySelector('[title]') ||
        areaStatus;

      const titulo = normalizarTexto(
        elementoComTitulo?.getAttribute?.('title') ||
        elementoComTitulo?.getAttribute?.('alt') ||
        areaStatus?.textContent ||
        ''
      );

      const encontrado = titulo.match(
        /Status\s+do\s+recebimento\s*:\s*([^(]+)/i
      );

      statusRecebimento =
        normalizarTexto(
          encontrado?.[1] || titulo
        );
    }

    return {
      notaFechada,
      canceladaSefaz,
      recebimentoConfirmado,
      estadoRecebimentoDerivado,
      statusRecebimento,
    };
  }

  // =====================================================
  // VERIFICACAO PREVIA: JA ESTA RECEBER — ANTES DE LANCAR
  // Nao depende da cor do icone nem da ausencia de "Pendente".
  // Exige a chamada nativa de Status para o nfKey DAQUELA linha.
  // =====================================================
  function linhaDeclaraStatusReceber(linha) {
    if (!linha) return false;
    const nfKeyLinha = somenteNumeros(nfKeyDaLinha(linha));
    if (!nfKeyLinha || estadoDaLinhaConsultaJson(linha).canceladaSefaz) return false;

    const acionadores = Array.from(
      linha.querySelectorAll('[onclick*="alterarStatusDeRecebimento"]')
    );

    return acionadores.some((acionador) => {
      const chamada = String(acionador.getAttribute('onclick') || '')
        .match(/alterarStatusDeRecebimento\s*\(\s*['"]?(\d+)['"]?/i);
      if (!chamada || chamada[1] !== nfKeyLinha) return false;

      const elementos = [acionador, ...acionador.querySelectorAll('[title], [alt]')];
      return elementos.some((elemento) => {
        const titulo = normalizarComparacao(
          elemento.getAttribute('title') || elemento.getAttribute('alt') || ''
        );
        const conteudo = titulo.match(/^status\s+do\s+recebimento\s*:\s*(.*)$/)?.[1] || '';
        if (!conteudo) return false;
        const statusPrincipal = conteudo.split('(')[0].trim();
        if (statusPrincipal !== 'receber') return false;
        const complemento = conteudo.match(/\(\s*([^)]*?)\s*\)/)?.[1];
        // Um segundo status divergente no titulo impede qualquer pulo automatico.
        return complemento === undefined || normalizarComparacao(complemento) === 'receber';
      });
    });
  }

  function linhaCorrespondeAChaveJson(linha, nota) {
    const chave = somenteNumeros(nota?.chaveAcesso);
    if (!linha || chave.length !== 44) return false;

    // Fonte preferida: a chave exata declarada dentro da linha da consulta.
    // NAO concatenamos os digitos do HTML: isso poderia inventar correspondencias.
    const htmlLinha = String(linha.outerHTML || '');
    if (htmlLinha.includes(chave)) return true;
    const chaveExplicita = htmlLinha.match(/(?:exibirChave\s*\(\s*['"]|data-chave=['"])(\d{44})/i)?.[1];
    // Se a linha possui OUTRA chave explicita, jamais aceitar coincidencia
    // de numero/serie/CNPJ como prova de identidade.
    if (chaveExplicita) return chaveExplicita === chave;

    // Alternativa segura para grades que omitem a chave no HTML:
    // confere numero, serie e CNPJ do emitente, todos extraidos da chave de 44 digitos.
    const cnpjEsperado = cnpjDaChaveAcesso(chave);
    const cnpjLinha = somenteNumeros(linha.querySelector('.coluna-cpf-cnpj')?.textContent || '');
    if (!cnpjEsperado || cnpjLinha !== cnpjEsperado) return false;

    const celulaNota = linha.querySelector('.linkNotaFiscal');
    const dados = String(celulaNota?.getAttribute('data-sort-value') || celulaNota?.textContent || '')
      .match(/^\s*(\d+)\s*(?:[|\/\-–—])\s*(\d+)/);
    if (!dados) return false;

    const numeroEsperado = numeroNfDaChaveAcesso(chave);
    const serieEsperada = chave.slice(22, 25);
    return Number(dados[1]) === Number(numeroEsperado)
      && Number(dados[2]) === Number(serieEsperada);
  }

  function pularNotaSeJaReceberNaConsulta(linha) {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota || !linha || estado.modoExecucao === 'consulta') return false;

    const nfKey = somenteNumeros(nfKeyDaLinha(linha));
    if (!nfKey) return false;

    // O nfKey sozinho e suficiente na fila mapeada, que ja tem identidade.
    // No JSON o resultado deve pertencer a chave buscada, nunca a uma linha antiga.
    const identidadeConfere = estado.modoFila === 'chaves_json'
      ? linhaCorrespondeAChaveJson(linha, nota)
      : nfKey === somenteNumeros(nota.nfKey);
    if (!identidadeConfere || !linhaDeclaraStatusReceber(linha)) return false;

    const numero = normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent || '')
      || nota.nota || nfKey;
    const mensagem = `NF ${numero} ja esta com status Receber na consulta da Bluesoft. `
      + 'Lancamento dispensado; seguindo para a proxima nota.';

    // Captura o nfKey da linha antes de finalizar: isso alimenta tambem a
    // memoria de Verificadas e a memoria JSON (44 digitos) sem abrir a NF.
    const atualizado = atualizarNotaAtual((item) => ({
      ...item,
      nfKey,
      nota: numero,
      status: 'ignorada',
      detalheStatus: mensagem,
      statusRecebimentoJaExistente: 'Receber',
    }));
    const registro = notaAtual(atualizado);
    // Sincronizacao secundaria: nunca impede o proximo item se Firebase falhar.
    gravarStatusRecebimentoFirebaseDiscretamente(registro, 'Receber');
    finalizarNotaAtual('ignorada', mensagem);
    return true;
  }

  function montarDadosConsultaJsonFirebase(
    nota,
    linha,
    nfKey
  ) {
    // IMPORTANTE: captura tudo da linha AGORA.
    // A próxima consulta poderá substituir a grade enquanto o Firebase grava.
    const chaveAcesso =
      somenteNumeros(nota?.chaveAcesso);

    const numeroCarga =
      numeroCargaDaLinhaConsultaJson(linha);

    const estadoLinha =
      estadoDaLinhaConsultaJson(linha);

    const agora =
      Date.now();

    const estadoDerivado =
      estadoLinha.estadoRecebimentoDerivado === 'pendente' &&
      numeroCarga > 0
        ? 'carga_gerada'
        : estadoLinha.estadoRecebimentoDerivado;

    const dados = {
      nfKey:
        somenteNumeros(nfKey),

      numeroCarga,
      temCarga:
        numeroCarga > 0,

      notaFechada:
        Boolean(estadoLinha.notaFechada),

      canceladaSefaz:
        Boolean(estadoLinha.canceladaSefaz),

      recebimentoConfirmado:
        Boolean(
          estadoLinha.recebimentoConfirmado
        ),

      recebimentoComCargaConfirmada:
        Boolean(
          estadoLinha.recebimentoConfirmado &&
          numeroCarga > 0
        ),

      estadoRecebimentoDerivado:
        estadoDerivado,

      estadoBluesoftVerificadoEmMs:
        agora,

      cargaVerificadaEmMs:
        agora,

      cargaLidaNaLinhaEmMs:
        agora,

      metadadosLinhaAtualizadosEmMs:
        agora,

      origemStatusRecebimento:
        'robo_consulta_json',

      cargaOrigem:
        'robo_consulta_json',

      estadoBluesoftSchema: 2,
      cargaSchema: 2,
    };

    if (chaveAcesso.length === 44) {
      dados.chaveAcesso =
        chaveAcesso;
    }

    if (estadoLinha.statusRecebimento) {
      dados.statusRecebimento =
        estadoLinha.statusRecebimento;
    }

    return dados;
  }

  async function gravarResultadoConsultaJsonFirebase(
    dados
  ) {
    if (!dados?.nfKey) {
      throw new Error(
        'Consulta sem nfKey para gravar no Firebase.'
      );
    }

    const db =
      await obterFirestoreStatus();

    let ultimoErro = null;

    for (let tentativa = 1; tentativa <= 2; tentativa++) {
      try {
        await db
          .collection(
            FIREBASE_STATUS_COLECAO
          )
          .doc(dados.nfKey)
          .set(
            dados,
            { merge: true }
          );

        return dados;
      } catch (erro) {
        ultimoErro = erro;

        if (tentativa < 2) {
          await new Promise(
            (resolve) =>
              window.setTimeout(resolve, 500)
          );
        }
      }
    }

    throw ultimoErro ||
      new Error(
        'Falha ao gravar a consulta no Firebase.'
      );
  }

  function finalizarConsultaJsonAtual(
    status,
    motivo,
    extras = {}
  ) {
    const estadoAntes =
      lerEstado();

    const atual =
      notaAtual(estadoAntes);

    if (!atual) return null;

    // Consulta fica em memória de 44 dígitos separada do lançamento.
    // Falhas técnicas continuam elegíveis para nova tentativa.
    if (status === 'nao_encontrada') {
      marcarChaveJsonVerificada(atual.chaveAcesso, 'consulta');
    }
    const fila =
      estadoAntes.fila.map(
        (nota, indice) =>
          indice === estadoAntes.indiceAtual
            ? {
                ...nota,
                ...extras,
                status,
                detalheStatus:
                  normalizarTexto(motivo),
                consultadaEm:
                  new Date().toISOString(),
              }
            : nota
      );

    const proximoIndice =
      estadoAntes.indiceAtual + 1;

    const terminou =
      proximoIndice >= fila.length;

    salvarEstado({
      ...estadoAntes,
      fila,
      indiceAtual: proximoIndice,
      nfKeyAtual: '',
      aberturaSolicitadaEm: 0,
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      ultimaTela: '',
      alertaSistema: '',
      alertaEm: '',
      pesquisaChaveIniciadaEm: 0,
      pesquisaChaveEnterEm: 0,
      pesquisaChaveResultadoEm: 0,
      pesquisaChaveAssinaturaInicial: '',
      pesquisaChaveSemCompradorDesde: 0,
      etapa:
        terminou
          ? 'fila_concluida'
          : 'proxima_nota',
      mensagem:
        terminou
          ? `Consultas concluídas. Último resultado: ${status}.`
          : `${motivo} Consultando a próxima chave.`,
      executando:
        !terminou,
      pausado:
        false,
    });

    const tipoRegistro =
      status === 'consultada'
        ? 'sucesso'
        : (
            status === 'nao_encontrada'
              ? 'aviso'
              : 'erro'
          );

    registrar(
      `${atual.nota || atual.chaveAcesso}: ${motivo}`,
      tipoRegistro
    );

    return {
      terminou,
      nota: atual,
    };
  }

  function processarResultadoConsultaJson(
    linha,
    nfKey
  ) {
    const estado =
      lerEstado();

    const nota =
      notaAtual(estado);

    if (
      !nota ||
      estado.modoExecucao !== 'consulta' ||
      estado.etapa === 'registrando_consulta_json'
    ) {
      return;
    }

    const atualizado = atualizarNotaAtual(
      (item) => ({
        ...item,
        nfKey:
          somenteNumeros(nfKey),
        nota:
          normalizarTexto(
            linha.querySelector(
              '.linkNotaFiscal'
            )?.textContent
          ) || item.nota,
        remetente:
          normalizarTexto(
            linha.querySelector(
              '.coluna-remetente'
            )?.textContent
          ) || item.remetente,
        cnpj:
          normalizarTexto(
            linha.querySelector(
              '.coluna-cpf-cnpj'
            )?.textContent
          ) || item.cnpj,
        status:
          'resultado_encontrado',
        detalheStatus:
          'NF localizada. Espera de 1 segundo concluída; registrando e seguindo.',
      })
    );

    salvarEstado({
      ...atualizado,
      etapa:
        'registrando_consulta_json',
      mensagem:
        `NF ${nota.nota || numeroNfDaChaveAcesso(nota.chaveAcesso)} localizada. ` +
        'Registrando resultado e liberando a próxima consulta.',
    });

    const notaAtualizada =
      notaAtual(lerEstado());

    // Tira uma fotografia dos dados antes de mudar a pesquisa.
    const dados =
      montarDadosConsultaJsonFirebase(
        notaAtualizada,
        linha,
        nfKey
      );

    const descricao =
      dados.canceladaSefaz
        ? 'Cancelada SEFAZ'
        : (
            dados.recebimentoConfirmado
              ? (
                  dados.numeroCarga > 0
                    ? `Recebida/fechada • carga ${dados.numeroCarga}`
                    : 'Recebida/fechada • sem carga'
                )
              : (
                  dados.numeroCarga > 0
                    ? `Carga ${dados.numeroCarga} • ainda não fechada`
                    : 'Sem carga • ainda não fechada'
                )
          );

    // Firebase em segundo plano:
    // a consulta da próxima chave NÃO espera a rede.
    gravarResultadoConsultaJsonFirebase(
      dados
    )
      .then(() => {
        marcarChaveJsonVerificada(notaAtualizada.chaveAcesso, 'consulta');
        console.info(
          '[Robô Lançador] Consulta JSON gravada no Firebase:',
          dados.nfKey,
          dados.chaveAcesso || '',
          descricao
        );
      })
      .catch((erro) => {
        console.warn(
          '[Robô Lançador] Consulta JSON: Firebase falhou após as tentativas; a chave poderá ser consultada novamente:',
          dados.nfKey,
          normalizarTexto(
            erro?.message || erro
          )
        );
      });

    finalizarConsultaJsonAtual(
      'consultada',
      `Consulta concluída: ${descricao}. Firebase enviado em segundo plano.`,
      {
        nfKey:
          somenteNumeros(nfKey),

        numeroCargaConsulta:
          Number(dados.numeroCarga || 0),

        notaFechadaConsulta:
          Boolean(dados.notaFechada),

        canceladaSefazConsulta:
          Boolean(dados.canceladaSefaz),

        recebimentoConfirmadoConsulta:
          Boolean(
            dados.recebimentoConfirmado
          ),

        estadoRecebimentoConsulta:
          dados.estadoRecebimentoDerivado ||
          '',
      }
    );

    // Como já esperamos 1 segundo depois de achar a NF,
    // a próxima consulta começa praticamente agora.
    agendarPulsoConsultaJson(30);
  }

  function assinaturaResultadoDaConsulta() {
    const linhas = linhasBrutasDaConsulta().map((linha) => {
      const nfKey = nfKeyDaLinha(linha);
      const nota = normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent || '');
      const cnpj = somenteNumeros(linha.querySelector('.coluna-cpf-cnpj')?.textContent || '');
      return `${nfKey}:${nota}:${cnpj}`;
    }).join('|');

    const textoResultado = normalizarTexto(
      document.querySelector('#resultado')?.innerText || '',
    ).slice(0, 1000);

    return `${linhas}||${textoResultado}`;
  }

  function resultadoDaConsultaInformaNenhumaNota() {
    const texto = normalizarComparacao(document.querySelector('#resultado')?.innerText || '');
    if (!texto) return false;

    return [
      'nenhuma nota fiscal encontrada',
      'nenhuma nota encontrada',
      'nenhum registro encontrado',
      'nenhum resultado encontrado',
      'nao foram encontradas notas',
      'nao foi encontrada nenhuma nota',
    ].some((sinal) => texto.includes(sinal));
  }

  function localizarLinhaDaChavePesquisada(nota, estado = lerEstado()) {
    const chave = somenteNumeros(nota?.chaveAcesso);
    const numeroEsperado = somenteNumeros(
      nota?.numeroNfOrigem || nota?.nota || numeroNfDaChaveAcesso(chave),
    ).replace(/^0+(?=\d)/, '');
    const cnpjEsperado = cnpjDaChaveAcesso(chave);

    const linhas = linhasBrutasDaConsulta();

    // 1) Melhor cenário: a própria chave de 44 dígitos está presente
    // em algum atributo/texto/HTML da linha retornada.
    const porChaveExata = linhas.filter((linha) => {
      const htmlNumerico = somenteNumeros(linha.outerHTML || '');
      const textoNumerico = somenteNumeros(linha.textContent || '');
      return Boolean(
        chave
        && (htmlNumerico.includes(chave) || textoNumerico.includes(chave))
      );
    });

    if (porChaveExata.length === 1) {
      return {
        linha: porChaveExata[0],
        quantidadeCorrespondentes: 1,
        totalLinhas: linhas.length,
        criterio: 'chave_exata',
      };
    }

    // 2) Compatibilidade com o código anterior: confere o número da NF
    // e o CNPJ que vêm codificados na própria chave.
    const porNumeroCnpj = linhas.filter((linha) => {
      const numeroLinha = somenteNumeros(
        linha.querySelector('.linkNotaFiscal')?.textContent || '',
      ).replace(/^0+(?=\d)/, '');

      const cnpjLinha = somenteNumeros(
        linha.querySelector('.coluna-cpf-cnpj')?.textContent || '',
      );

      const numeroConfere = numeroEsperado ? numeroLinha === numeroEsperado : true;
      const cnpjConfere = cnpjEsperado ? cnpjLinha.includes(cnpjEsperado) : true;

      return numeroConfere && cnpjConfere;
    });

    if (porNumeroCnpj.length === 1) {
      return {
        linha: porNumeroCnpj[0],
        quantidadeCorrespondentes: 1,
        totalLinhas: linhas.length,
        criterio: 'numero_cnpj',
      };
    }

    // 3) REGRA IMPORTANTE PARA A PESQUISA POR CHAVE:
    // se a consulta realmente mudou DEPOIS do Enter e há somente UMA linha,
    // usamos essa linha. Como o filtro enviado foi uma chave NF-e exata,
    // uma única linha nova é o próprio resultado da pesquisa.
    //
    // Isso corrige o caso em que a Bluesoft mostra a NF na tela, mas as
    // classes .linkNotaFiscal/.coluna-cpf-cnpj ainda não estão completas.
    const assinaturaAtual = assinaturaResultadoDaConsulta();
    const assinaturaInicial = String(estado?.pesquisaChaveAssinaturaInicial || '');
    const resultadoMudou = Boolean(
      assinaturaInicial
      && assinaturaAtual
      && assinaturaAtual !== assinaturaInicial
    );

    if (resultadoMudou && linhas.length === 1) {
      return {
        linha: linhas[0],
        quantidadeCorrespondentes: 1,
        totalLinhas: 1,
        criterio: 'unica_linha_apos_pesquisa',
      };
    }

    return {
      linha: null,
      quantidadeCorrespondentes: Math.max(
        porChaveExata.length,
        porNumeroCnpj.length,
      ),
      totalLinhas: linhas.length,
      criterio: '',
    };
  }

  function dispararColagemEEnterNoCampoChave(campo, chave) {
    campo.focus();

    try {
      if (typeof DataTransfer === 'function' && typeof ClipboardEvent === 'function') {
        const transferencia = new DataTransfer();
        transferencia.setData('text/plain', chave);
        campo.dispatchEvent(new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: transferencia,
        }));
      }
    } catch {
      // Continua pela atribuição direta.
    }

    try {
      const descritor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      if (descritor?.set) descritor.set.call(campo, chave);
      else campo.value = chave;
    } catch {
      campo.value = chave;
    }

    campo.dispatchEvent(new Event('input', { bubbles: true }));
    campo.dispatchEvent(new Event('change', { bubbles: true }));

    try {
      campo.setSelectionRange(chave.length, chave.length);
    } catch {
      // Sem impacto.
    }

    const dadosEnter = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    };

    campo.dispatchEvent(new KeyboardEvent('keydown', dadosEnter));
    campo.dispatchEvent(new KeyboardEvent('keypress', dadosEnter));
    campo.dispatchEvent(new KeyboardEvent('keyup', dadosEnter));
  }

  function notaAtualPrecisaPesquisaPorChave(estado = lerEstado()) {
    const nota = notaAtual(estado);
    return Boolean(
      nota
      && estado.modoFila === 'chaves_json'
      && somenteNumeros(nota.chaveAcesso).length === 44
      && !somenteNumeros(nota.nfKey),
    );
  }

  // =====================================================
  // CONSULTA_RAPIDA_JSON
  // Pulso exclusivo do modo consulta. Não altera o ritmo do lançador.
  // =====================================================
  function agendarPulsoConsultaJson(atrasoMs = INTERVALO_PULSO_CONSULTA_JSON) {
    if (timerConsultaRapidaJson) {
      window.clearTimeout(timerConsultaRapidaJson);
    }

    timerConsultaRapidaJson = window.setTimeout(() => {
      timerConsultaRapidaJson = null;

      const estado = lerEstado();

      if (
        paginaAtual() !== 'consulta' ||
        !estado.executando ||
        estado.pausado ||
        estado.modoFila !== 'chaves_json' ||
        estado.modoExecucao !== 'consulta' ||
        estado.indiceAtual >= estado.fila.length
      ) {
        return;
      }

      // Chama apenas a parte da pesquisa.
      // Assim não precisamos esperar o monitor geral de 700 ms.
      acompanharPesquisaDaChaveAtual();
    }, Math.max(20, Number(atrasoMs || 0)));
  }

  function iniciarPesquisaDaChaveAtual() {
    if (paginaAtual() !== 'consulta') return;

    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    const chave = somenteNumeros(nota.chaveAcesso);
    if (chave.length === 44 && lerChavesJsonVerificadas(estado.modoExecucao).has(chave)) {
      if (estado.modoExecucao === 'consulta') {
        finalizarConsultaJsonAtual('ignorada', 'Chave já consultada anteriormente: pesquisa dispensada.');
        agendarPulsoConsultaJson(30);
      } else {
        finalizarNotaAtual('ignorada', 'Chave já testada anteriormente no lançamento: pesquisa dispensada.');
      }
      return;
    }
    if (chave.length !== 44) {
      ignorarProblemaOuPausar('Item do JSON sem chave válida de 44 dígitos.');
      return;
    }

    const campo = document.querySelector('input[name="chave"]');
    if (!campo) {
      falharEtapa('pesquisar_chave', 'Não encontrei o campo “Chave NF-e” na tela de consulta.');
      return;
    }

    const assinaturaInicial = assinaturaResultadoDaConsulta();

    salvarEstado({
      ...estado,
      etapa: 'pesquisando_chave',
      pesquisaChaveIniciadaEm: Date.now(),
      pesquisaChaveEnterEm: 0,
      pesquisaChaveResultadoEm: 0,
      pesquisaChaveAssinaturaInicial: assinaturaInicial,
      pesquisaChaveSemCompradorDesde: 0,
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      mensagem: `Pesquisando chave ${estado.indiceAtual + 1}/${estado.fila.length}: ${chave}`,
    });

    atualizarNotaAtual((item) => ({
      ...item,
      status: 'pesquisando_chave',
      detalheStatus: 'Chave enviada à consulta; aguardando o resultado.',
    }));

    registrar(
      `Pesquisando chave ${estado.indiceAtual + 1}/${estado.fila.length} — NF ${nota.nota || numeroNfDaChaveAcesso(chave)}.`,
      'info',
    );

    window.setTimeout(() => {
      if (paginaAtual() !== 'consulta') return;
      const atual = lerEstado();
      if (!atual.executando || atual.pausado || atual.etapa !== 'pesquisando_chave') return;

      dispararColagemEEnterNoCampoChave(campo, chave);

      // O relógio da trava começa exatamente depois do Enter.
      const depoisDoEnter = lerEstado();
      if (!depoisDoEnter.executando || depoisDoEnter.pausado) return;

      salvarEstado({
        ...depoisDoEnter,
        pesquisaChaveEnterEm: Date.now(),
        mensagem: `Enter enviado para a chave ${chave}. Aguardando até ${Math.round((depoisDoEnter.modoExecucao === 'consulta' ? TEMPO_MAXIMO_PESQUISA_CHAVE : TEMPO_MAXIMO_PESQUISA_CHAVE_LANCAR) / 1000)} segundos pelo resultado...`,
      });

      // Consulta rápida: verifica a resposta a cada ~100 ms.
      agendarPulsoConsultaJson(80);
    }, 90);
  }

  function concluirResolucaoDaChave(linha, comprador) {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    const dados = dadosDaLinha(linha, comprador.nome);
    const nfKey = somenteNumeros(dados.nfKey);

    if (!nfKey) {
      falharEtapa('pesquisar_chave', 'A linha apareceu, mas não consegui obter o nfKey interno da Bluesoft.');
      return;
    }

    if (estado.modoExecucao === 'lancar' && !catalogoAtivoCrf()) return; // reavaliado pelo monitor
    if (estado.modoExecucao === 'lancar' && !compradorEstaSelecionado(comprador.nome)) {
      atualizarNotaAtual(item => ({
        ...item, ...dados,
        chaveAcesso: somenteNumeros(item.chaveAcesso),
        status: 'ignorada',
        detalheStatus: 'Comprador não selecionado para lançamento.',
      }));
      finalizarNotaAtual('ignorada',
        `NF ${dados.nota || nota.nota || nfKey} ignorada: comprador ${comprador.nome} não selecionado.`,
        { marcarVerificada: false });
      return;
    }

    const atualizado = atualizarNotaAtual((item) => ({
      ...item,
      ...dados,
      chaveAcesso: somenteNumeros(item.chaveAcesso),
      fornecedorOrigem: item.fornecedorOrigem || dados.remetente || '',
      status: 'pendente',
      detalheStatus: 'Chave localizada e comprador computado. Pronta para abrir.',
    }));

    salvarEstado({
      ...atualizado,
      etapa: 'proxima_nota',
      pesquisaChaveIniciadaEm: 0,
      pesquisaChaveEnterEm: 0,
      pesquisaChaveResultadoEm: 0,
      pesquisaChaveAssinaturaInicial: '',
      pesquisaChaveSemCompradorDesde: 0,
      mensagem: `Chave localizada: NF ${dados.nota || nota.nota || nfKey} — comprador ${comprador.nome}. Abrindo o lançamento.`,
    });

    registrar(
      `Chave localizada: NF ${dados.nota || nota.nota || nfKey}; comprador ${comprador.nome}.`,
      'sucesso',
    );
  }

  function acompanharPesquisaDaChaveAtual() {
    if (paginaAtual() !== 'consulta') return;

    let estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    const chave = somenteNumeros(nota.chaveAcesso);
    const iniciadaEm = Number(estado.pesquisaChaveIniciadaEm || 0);
    const enterEm = Number(estado.pesquisaChaveEnterEm || 0);

    if (!iniciadaEm) {
      iniciarPesquisaDaChaveAtual();
      return;
    }

    // Ainda não terminou de disparar colagem + Enter.
    if (!enterEm) return;

    const decorridoAposEnter = Date.now() - enterEm;
    const tempoMaximoPesquisa = estado.modoExecucao === 'consulta'
      ? TEMPO_MAXIMO_PESQUISA_CHAVE
      : TEMPO_MAXIMO_PESQUISA_CHAVE_LANCAR;
    const localizacao = localizarLinhaDaChavePesquisada(nota, estado);

    // =====================================================
    // TRAVA DA PESQUISA APÓS O ENTER
    // CTRL + F: TRAVA DA PESQUISA APÓS O ENTER
    //
    // Os 5 segundos servem SOMENTE para esperar o resultado aparecer.
    // Assim que uma linha da pesquisa é reconhecida, o cronômetro deixa
    // de ter poder para abortar esta nota.
    // =====================================================
    if (!localizacao.linha) {
      // A Bluesoft às vezes responde explicitamente "nenhuma nota" antes do prazo.
      // Só confiamos nessa mensagem se a área de resultados MUDOU após o Enter,
      // não há carregamento e a resposta estável persistiu por pelo menos 650ms.
      // Isso impede aproveitar, por engano, um "nenhuma nota" da chave anterior.
      const assinaturaNova = assinaturaResultadoDaConsulta();
      const assinaturaAnterior = String(estado.pesquisaChaveAssinaturaInicial || '');
      const respostaVaziaNova = Boolean(
        assinaturaAnterior && assinaturaNova !== assinaturaAnterior
        && resultadoDaConsultaInformaNenhumaNota()
        && !carregamentoVisivel()
      );
      if (respostaVaziaNova && ficouEstavel(
        `pesquisa-vazia:${chave}`, assinaturaNova, TEMPO_MINIMO_RESPOSTA_VAZIA_ESTAVEL
      )) {
        const motivo = `A consulta respondeu que não encontrou a chave ${chave}. Indo para a próxima sem esperar o prazo completo.`;
        if (estado.modoExecucao === 'consulta') {
          finalizarConsultaJsonAtual('nao_encontrada', motivo);
          agendarPulsoConsultaJson(30);
        } else {
          ignorarProblemaOuPausar(motivo, { marcarVerificada: false });
        }
        return;
      }
      if (decorridoAposEnter < tempoMaximoPesquisa) {
        if (estado.modoExecucao === 'consulta') {
          const restante =
            tempoMaximoPesquisa -
            decorridoAposEnter;

          agendarPulsoConsultaJson(
            Math.min(
              INTERVALO_PULSO_CONSULTA_JSON,
              Math.max(20, restante)
            )
          );
        }

        return;
      }

      if (estado.modoExecucao === 'consulta') {
        finalizarConsultaJsonAtual(
          'nao_encontrada',
          `A chave ${chave} não retornou nenhuma NF identificável em 5 segundos.`
        );

        // Próxima chave praticamente imediatamente.
        agendarPulsoConsultaJson(30);
      } else {
        ignorarProblemaOuPausar(
          `A chave ${chave} não retornou nenhuma NF identificável em ${Math.round(tempoMaximoPesquisa / 1000)} segundos após o Enter. Sem lançamento confirmado.`,
          { marcarVerificada: false },
        );
      }
      return;
    }

    // A PESQUISA APARECEU. Grava essa informação imediatamente.
    // Mesmo que comprador, ícone ou nfKey ainda estejam sendo montados,
    // esta nota não poderá mais ser descartada pelo limite dos 5 segundos.
    if (!Number(estado.pesquisaChaveResultadoEm || 0)) {
      estado = salvarEstado({
        ...estado,
        pesquisaChaveResultadoEm: Date.now(),
        mensagem:
          estado.modoExecucao === 'consulta'
            ? `Pesquisa concluída para a chave ${chave}. Aguardando a linha estabilizar para registrar a consulta...`
            : `Pesquisa concluída para a chave ${chave}. Aguardando os dados da NF ficarem prontos para lançar...`,
      });

      atualizarNotaAtual((item) => ({
        ...item,
        status: 'resultado_encontrado',
        detalheStatus: `Resultado reconhecido pelo critério ${localizacao.criterio || 'linha da pesquisa'}.`,
      }));

      registrar(
        `Resultado da pesquisa encontrado para ${chave}. Critério: ${localizacao.criterio || 'linha retornada'}.`,
        'sucesso',
      );

      // Modo consulta: não espera o monitor de 700ms.
      // Volta exatamente quando completar ~1s desde que a linha apareceu.
      if (estado.modoExecucao === 'consulta') {
        agendarPulsoConsultaJson(
          TEMPO_APOS_ENCONTRAR_CONSULTA_JSON
        );
      }

      return;
    }

    const linha = localizacao.linha;

    // No modo CONSULTA não ficamos presos no spinner da Bluesoft.
    // A linha já foi identificada; damos 1s e lemos o que estiver nela.
    if (
      estado.modoExecucao !== 'consulta' &&
      carregamentoVisivel()
    ) {
      return;
    }

    const nfKey = nfKeyDaLinha(linha);

    // nfKey ainda não foi colocado no DOM.
    if (!nfKey) {
      const resultadoEm =
        Number(
          estado.pesquisaChaveResultadoEm || 0
        );

      if (estado.modoExecucao === 'consulta') {
        const desdeResultado =
          resultadoEm
            ? Date.now() - resultadoEm
            : 0;

        if (
          desdeResultado <
          TEMPO_MAXIMO_NFKEY_CONSULTA_JSON
        ) {
          agendarPulsoConsultaJson(
            Math.min(
              INTERVALO_PULSO_CONSULTA_JSON,
              TEMPO_MAXIMO_NFKEY_CONSULTA_JSON -
                desdeResultado
            )
          );
          return;
        }

        finalizarConsultaJsonAtual(
          'erro_consulta',
          `A NF da chave ${chave} apareceu, mas o nfKey interno da Bluesoft não ficou disponível após 1 segundo.`
        );

        agendarPulsoConsultaJson(30);
        return;
      }

      salvarEstado({
        ...estado,
        mensagem:
          `NF da chave ${chave} já apareceu. Aguardando o identificador interno da Bluesoft...`,
      });
      return;
    }

    // MODO JSON CONSULTA:
    // não espera comprador, não exige botão de lançamento e não abre janela.
    if (
      estado.modoExecucao === 'consulta'
    ) {
      const resultadoEm =
        Number(
          estado.pesquisaChaveResultadoEm || 0
        );

      if (resultadoEm) {
        const decorrido =
          Date.now() - resultadoEm;

        if (
          decorrido <
          TEMPO_APOS_ENCONTRAR_CONSULTA_JSON
        ) {
          agendarPulsoConsultaJson(
            Math.max(
              20,
              TEMPO_APOS_ENCONTRAR_CONSULTA_JSON -
                decorrido
            )
          );

          return;
        }
      }

      processarResultadoConsultaJson(
        linha,
        nfKey
      );

      return;
    }

    // CANCELADA ANTES DE LANÇAR — MODO JSON "CONSULTAR E LANÇAR"
    // A linha já apareceu e o nfKey já existe. Antes de esperar comprador,
    // botão ou abrir qualquer janela, verificamos o status da própria consulta.
    if (estadoDaLinhaConsultaJson(linha).canceladaSefaz) {
      atualizarNotaAtual((item) => ({
        ...item,
        nfKey: somenteNumeros(nfKey),
        nota: normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent) || item.nota,
        status: 'abortada',
        detalheStatus: 'Nota fiscal cancelada detectada na consulta. Nenhuma tentativa de lançamento foi feita.',
      }));

      finalizarNotaAtual(
        'abortada',
        `NF ${normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent) || nota.nota || nfKey} está cancelada na consulta da Bluesoft. Abortada antes de tentar lançar.`,
        { cancelamentoConfirmado: true },
      );
      return;
    }

    // JSON CONSULTAR E LANCAR: antes de esperar comprador e abrir janela,
    // consulta o Status da NF retornada. Se ja esta Receber, pula imediatamente.
    if (pularNotaSeJaReceberNaConsulta(linha)) return;

    if (lerNotasVerificadas().has(somenteNumeros(nfKey))) {
      atualizarNotaAtual((item) => ({
        ...item,
        nfKey: somenteNumeros(nfKey),
        status: 'ignorada',
        detalheStatus: 'Nota já estava na memória de verificadas.',
      }));

      finalizarNotaAtual(
        'ignorada',
        `A chave ${chave} já corresponde a uma nota verificada pelo robô. Pulando.`,
      );
      return;
    }

    // O ícone pode surgir alguns instantes depois da linha.
    // Como a pesquisa já foi encontrada, aguardamos em vez de pular.
    const icone = iconeNotaDaLinha(linha);
    if (!icone) {
      salvarEstado({
        ...estado,
        mensagem: `NF ${nota.nota || numeroNfDaChaveAcesso(chave)} encontrada. Aguardando o botão de lançamento ficar disponível...`,
      });
      return;
    }

    const comprador = compradorDaLinha(linha);

    if (!comprador.pronto) {
      if (estado.etapa !== 'aguardando_comprador_chave') {
        const atualizado = atualizarNotaAtual((item) => ({
          ...item,
          nfKey: somenteNumeros(nfKey),
          status: 'aguardando_comprador',
          detalheStatus: 'NF localizada; aguardando a extensão terminar a coluna de comprador.',
        }));

        estado = salvarEstado({
          ...atualizado,
          etapa: 'aguardando_comprador_chave',
          mensagem: `NF localizada. Aguardando o comprador da chave ${chave}.`,
        });

        registrar(
          `NF ${nota.nota || numeroNfDaChaveAcesso(chave)} localizada; aguardando comprador.`,
          'info',
        );
      }

      // Mantemos uma proteção específica do comprador (60 s), separada
      // completamente dos 5 segundos usados só para encontrar a pesquisa.
      const resultadoEm = Number(estado.pesquisaChaveResultadoEm || iniciadaEm);
      if (Date.now() - resultadoEm >= TEMPO_MAXIMO_COMPRADOR_CHAVE) {
        falharEtapa(
          'pesquisar_chave',
          `A NF apareceu, mas o comprador não terminou de ser computado em ${Math.round(TEMPO_MAXIMO_COMPRADOR_CHAVE / 1000)} segundos.`,
        );
      }
      return;
    }

    if (!comprador.nome) {
      // ESPERA EXTRA COMPRADOR JSON
      // Às vezes a extensão sinaliza "pronto" antes de conseguir obter o nome
      // de uma NF que ainda não consta no Firebase. Não pule imediatamente.
      const agora = Date.now();
      const primeiroSemNome = Number(estado.pesquisaChaveSemCompradorDesde || 0);
      if (!primeiroSemNome) {
        const atualizado = atualizarNotaAtual((item) => ({
          ...item,
          nfKey: somenteNumeros(nfKey),
          status: 'aguardando_comprador',
          detalheStatus: 'Coluna pronta, mas sem nome. Aguardando mais 12 segundos para o comprador aparecer.',
        }));
        salvarEstado({
          ...atualizado,
          etapa: 'aguardando_comprador_chave',
          pesquisaChaveSemCompradorDesde: agora,
          mensagem: `NF localizada, mas sem comprador. Aguardando até 12 segundos adicionais: ${chave}.`,
        });
        return;
      }

      const restantes = TEMPO_EXTRA_SEM_COMPRADOR_CHAVE - (agora - primeiroSemNome);
      if (restantes > 0) {
        const segundos = Math.ceil(restantes / 1000);
        const mensagem = `NF localizada, aguardando comprador (${segundos} s restantes). Assim que aparecer, será lançada.`;
        if (estado.mensagem !== mensagem) {
          salvarEstado({ ...estado, mensagem });
        }
        return;
      }

      atualizarNotaAtual((item) => ({
        ...item,
        nfKey: somenteNumeros(nfKey),
        nota: normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent) || item.nota,
        status: 'ignorada',
        detalheStatus: 'Sem comprador após 12 segundos adicionais. Liberada para uma nova tentativa futura.',
      }));

      ignorarProblemaOuPausar(
        `A chave ${chave} foi localizada, mas o comprador não apareceu após ${Math.round(TEMPO_EXTRA_SEM_COMPRADOR_CHAVE / 1000)} segundos extras. Sem recebimento confirmado.`,
        { marcarVerificada: false },
      );
      return;
    }

    // A partir daqui volta integralmente para o fluxo antigo:
    // resolve nfKey/comprador -> abrirNotaAtual() -> recebimento.
    concluirResolucaoDaChave(linha, comprador);
  }

  function prepararOuAbrirNotaAtual() {
    const estado = lerEstado();

    if (
      estado.modoFila === 'chaves_json' &&
      estado.modoExecucao === 'consulta'
    ) {
      iniciarPesquisaDaChaveAtual();
      return;
    }

    if (notaAtualPrecisaPesquisaPorChave(estado)) {
      iniciarPesquisaDaChaveAtual();
      return;
    }

    abrirNotaAtual();
  }

  function linhaPeloNfKey(nfKey) {
    return linhasDaConsulta().find((linha) => nfKeyDaLinha(linha) === String(nfKey)) || null;
  }

  function atualizarMarcacoesDaGrade(estado = lerEstado()) {
    if (paginaAtual() !== 'consulta') return;
    const mapa = new Map(estado.fila.map((nota, indice) => [String(nota.nfKey), { nota, indice }]));
    const verificadas = lerNotasVerificadas();
    const classesControle = ['rln-mapeada', 'rln-atual', 'rln-concluida', 'rln-abortada', 'rln-ignorada', 'rln-verificada'];

    for (const linha of linhasDaConsulta()) {
      const nfKey = nfKeyDaLinha(linha);
      const item = mapa.get(nfKey);
      let classeDesejada = '';
      if (item?.nota.status === 'concluida') classeDesejada = 'rln-concluida';
      else if (item?.nota.status === 'abortada') classeDesejada = 'rln-abortada';
      else if (['ignorada', 'adiada_tecnica'].includes(item?.nota.status)) classeDesejada = 'rln-ignorada';
      else if (item?.indice === estado.indiceAtual) classeDesejada = 'rln-atual';
      else if (item) classeDesejada = 'rln-mapeada';
      else if (verificadas.has(somenteNumeros(nfKey))) classeDesejada = 'rln-verificada';

      const classeAtual = classesControle.find((classe) => linha.classList.contains(classe)) || '';
      if (classeAtual === classeDesejada) continue;
      linha.classList.remove(...classesControle);
      if (classeDesejada) linha.classList.add(classeDesejada);
    }
  }

  function atualizarNotaAtual(transformador) {
    return alterarEstado((estado) => ({
      ...estado,
      fila: estado.fila.map((nota, indice) => (
        indice === estado.indiceAtual ? transformador(nota) : nota
      )),
    }));
  }

  function finalizarNotaAtual(status, motivo, opcoes = {}) {
    // Janela atrasada não pode finalizar nem contaminar a NF seguinte.
    if (paginaAtual() !== 'consulta' && (!ehJanelaDoFluxo() || !conferirIdentidadeDaNota())) return null;
    cancelarCadastroPre();
    const estadoAntes = lerEstado();
    const atual = notaAtual(estadoAntes);
    if (!atual) return null;

    // Proteção central contra chamadas de abortar vindas de caminhos indiretos.
    // Apenas um clique CONSCIENTE em "Abortar atual" pode forçar avanço com AutoAbortar desligado.
    if (!lerAjustes().autoAbortar && ['abortada', 'nao_confirmada', 'adiada_tecnica'].includes(status)
      && opcoes.forcarAvancoManual !== true) {
      if (status === 'abortada') registrarDivergenciaPorMotivo(motivo);
      pausarPorAutoAbortarDesligado(`Resultado automático ${status}: ${motivo}`);
      return { pausado: true, nota: atual };
    }

    // Recebimento comprovado e verificação definitiva são memórias diferentes.
    const recebimentoComprovado = status === 'concluida'
      || (status === 'ignorada' && atual.statusRecebimentoJaExistente === 'Receber');
    const grade = status === 'abortada' ? (opcoes.avaliacaoGrade ||
      (paginaAtual() === 'consulta' ? avaliacaoPopupAtual(atual) : lerAvaliacaoGrade())) : null;
    const finalizadaEm = new Date().toISOString();
    // Usar exatamente o resultado deste aborto, nunca uma divergência antiga.
    const registro = aplicarResultadoAoRelatorio(estadoAntes, atual, status, motivo, finalizadaEm, grade, opcoes);
    // A mesma evidência definitiva recém-gravada no relatório alimenta a
    // memória NF. Não usar registros antigos, recebimentos, cancelamentos ou
    // resultados técnicos; a memória de chaves JSON continua independente.
    const verificadaNoMapeamento = estadoAntes.modoExecucao !== 'consulta' &&
      status === 'abortada' && registro?.nfKey === somenteNumeros(atual.nfKey) &&
      registro.finalizadaEm === finalizadaEm && registro.verificacaoDefinitiva === true &&
      abortoComResultadoDefinitivo(registro, motivo, opcoes);
    if (verificadaNoMapeamento) {
      marcarNotaVerificada(atual.nfKey);
      console.info(`[RLN] NF ${atual.nfKey}: divergência definitiva gravada nas verificadas.`, registro.tipos);
    }
    if (recebimentoComprovado && opcoes.marcarVerificada !== false &&
        estadoAntes.modoFila === 'chaves_json' && estadoAntes.modoExecucao === 'lancar') {
      marcarChaveJsonVerificada(atual.chaveAcesso, 'lancar');
    }

    const fila = estadoAntes.fila.map((nota, indice) => (
      indice === estadoAntes.indiceAtual
        ? {
          ...nota,
          status,
          detalheStatus: normalizarTexto(motivo),
          finalizadaEm,
          verificadaNoMapeamento,
        }
        : nota
    ));
    const proximoIndice = estadoAntes.indiceAtual + 1;
    const terminou = proximoIndice >= fila.length;

    salvarEstado({
      ...estadoAntes,
      fila,
      indiceAtual: proximoIndice,
      nfKeyAtual: '',
      aberturaSolicitadaEm: 0,
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      ultimaTela: '',
      alertaSistema: '',
      alertaEm: '',
      pesquisaChaveIniciadaEm: 0,
      pesquisaChaveEnterEm: 0,
      pesquisaChaveResultadoEm: 0,
      pesquisaChaveAssinaturaInicial: '',
      pesquisaChaveSemCompradorDesde: 0,
      liberacaoRomaneioId: '',
      liberacaoRomaneioIniciadaEm: 0,
      recuperacaoPedidos: null,
      nfKeySelecaoPedidosVisitada: '',
      preCadastroEsperaDesde: 0,
      divergenciaPendente: null,
      crfExec: null,
      etapa: terminou ? 'fila_concluida' : 'proxima_nota',
      mensagem: terminou
        ? `Fila concluída. Última nota: ${status}.`
        : `${motivo} Seguindo para a próxima nota.`,
      executando: !terminou,
      pausado: false,
      etapaAntesPausa: '',
    });
    const tipoRegistro = status === 'concluida'
      ? 'sucesso'
      : (['ignorada', 'adiada_tecnica'].includes(status) ? 'aviso' : 'erro');
    registrar(`${atual.nota || atual.nfKey}: ${motivo}`, tipoRegistro);
    return { terminou, nota: atual };
  }

  function falharEtapa(etapa, mensagem) {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    // Sem AutoAbortar, a PRIMEIRA falha já pausa para permitir baixar o HTML;
    // não tenta clicar de novo, não fecha popup e não avança o índice.
    if (!lerAjustes().autoAbortar) {
      pausarPorAutoAbortarDesligado(`Falha em ${etapa}: ${mensagem}`);
      return;
    }

    const chave = `${nota.nfKey}:${etapa}`;
    const quantidade = Number(estado.tentativas[chave] || 0) + 1;
    const tentativas = { ...estado.tentativas, [chave]: quantidade };

    if (quantidade < 2) {
      salvarEstado({
        ...estado,
        tentativas,
        etapa: 'repetir_abertura',
        divergenciaPendente: null,
        aberturaSolicitadaEm: 0,
        acaoAtual: '',
        acaoSolicitadaEm: 0,
        ultimaTela: '',
        alertaSistema: '',
        mensagem: `Falha 1/2: ${mensagem} Vou tentar esta nota mais uma vez.`,
        executando: true,
        pausado: false,
      });
      atualizarNotaAtual((item) => ({
        ...item,
        status: 'tentando_novamente',
        detalheStatus: mensagem,
      }));
      registrar(`Falha 1/2 na nota ${nota.nota || nota.nfKey}: ${mensagem}`, 'aviso');
      return;
    }

    salvarEstado({ ...estado, tentativas });
    finalizarNotaAtual('abortada', `Falha repetida 2/2: ${mensagem}`, { falhaTecnica: true });
  }

  function fecharDocumentoDoFluxo() {
    if (paginaAtual() === 'consulta') return;
    documentoEncerradoParaRobo = true;
    window.setTimeout(() => {
      try {
        window.close();
      } catch {
        // Mesmo se o navegador impedir o fechamento, este documento fica inerte.
      }
    }, 80);
  }

  function falharEFechar(etapa, mensagem) {
    if (paginaAtual() === 'consulta' || (ehJanelaDoFluxo() && conferirIdentidadeDaNota())) {
      registrarDivergenciaPorMotivo(mensagem);
    }
    if (!lerAjustes().autoAbortar) {
      pausarPorAutoAbortarDesligado(`Falha em ${etapa}: ${mensagem}`);
      return; // Janela fica ABERTA, DOM intacto e índice inalterado.
    }
    // IMPORTANTE: primeiro tornamos esta janela inerte. Assim uma falha não
    // consegue rodar de novo nesta mesma tela e consumir a segunda tentativa.
    if (paginaAtual() !== 'consulta') documentoEncerradoParaRobo = true;
    falharEtapa(etapa, mensagem);
    if (paginaAtual() !== 'consulta') {
      window.setTimeout(() => {
        try {
          window.close();
        } catch {
          // A janela nomeada será reutilizada na repetição.
        }
      }, 80);
    }
  }

  function abortarAutomaticamente(motivo, opcoes = {}) {
    const estadoPesquisa = lerEstado();
    const notaPesquisa = notaAtual(estadoPesquisa);
    if (notaPesquisa && estadoPesquisa.tentativas[`${notaPesquisa.nfKey}:pesquisa_pedidos_incompleta`] &&
        (tiposDivergenciaPorMotivo(motivo).includes('sem_pedido') ||
         pendenciaDivergenciaDaNota(estadoPesquisa, notaPesquisa)?.tipos?.includes('sem_pedido'))) {
      pausarFalhaTecnicaPedidos('O pedido comprovado em pesquisa incompleta foi rejeitado pela Bluesoft; ausência de outros pedidos não comprovada. ' + motivo);
      return;
    }
    if (paginaAtual() === 'consulta' || (ehJanelaDoFluxo() && conferirIdentidadeDaNota())) {
      registrarDivergenciaPorMotivo(motivo);
    }
    if (!lerAjustes().autoAbortar) {
      if (paginaAtual() !== 'consulta' && !conferirIdentidadeDaNota()) return;
      pausarPorAutoAbortarDesligado(motivo);
      return;
    }
    const estado = lerEstado();
    const atual = notaAtual(estado);
    if (!atual) {
      fecharDocumentoDoFluxo();
      return;
    }

    if (paginaAtual() !== 'consulta') {
      const dona = obterNfKeyDonaDoDocumento();

      // Uma janela antiga jamais pode abortar a nota que acabou de virar a
      // notaAtual da fila. Se a propriedade não bater, apenas matamos a janela.
      if (dona && somenteNumeros(atual.nfKey) !== dona) {
        fecharDocumentoDoFluxo();
        return;
      }

      // Desliga o monitor ANTES de avançar indiceAtual. Mesmo que window.close()
      // demore ou seja bloqueado, esta tela nunca mais executará outra nota.
      documentoEncerradoParaRobo = true;
    }

    const resultado = finalizarNotaAtual('abortada', motivo, opcoes);
    if (resultado?.pausado) documentoEncerradoParaRobo = false;
    if (paginaAtual() !== 'consulta' && resultado && !resultado.pausado) {
      window.setTimeout(() => {
        try {
          window.close();
        } catch {
          // A consulta principal já recebeu o avanço da fila.
        }
      }, 80);
    }
  }

  // Use Ctrl + F e procure por: PULAR NOTA INDISPONIVEL
  // Quando a URL ainda é a de recebimento, mas a Bluesoft devolve a tela
  // completa de consulta da Nota Fiscal, o recebimento já não está disponível
  // para esta nota (ex.: outro usuário concluiu/cancelou enquanto ela estava
  // na fila, ou ela entrou por um filtro incorreto). Não é falha do robô:
  // apenas marca como ignorada e segue para a próxima.
  function pularNotaIndisponivelAutomaticamente(motivo) {
    if (!lerAjustes().autoAbortar) {
      pausarPorAutoAbortarDesligado(`Nota indisponível no recebimento: ${motivo}`);
      return;
    }
    const estado = lerEstado();
    const atual = notaAtual(estado);
    if (!atual) {
      fecharDocumentoDoFluxo();
      return;
    }

    if (paginaAtual() !== 'consulta') {
      const dona = obterNfKeyDonaDoDocumento();
      if (dona && somenteNumeros(atual.nfKey) !== dona) {
        fecharDocumentoDoFluxo();
        return;
      }
      documentoEncerradoParaRobo = true;
    }

    const resultado = finalizarNotaAtual('ignorada', motivo);
    if (paginaAtual() !== 'consulta' && resultado && !resultado.pausado) {
      window.setTimeout(() => {
        try {
          window.close();
        } catch {
          // A consulta principal continuará a fila normalmente.
        }
      }, 80);
    }
  }

  function pausarAutomacao(motivo, etapa = 'decisao_manual_necessaria') {
    cancelarCadastroPre();
    const estado = lerEstado();
    if (estado.pausado && estado.etapa === etapa && estado.mensagem === motivo) return;
    salvarEstado({
      ...estado,
      pausado: true,
      // Mantém a etapa real para Retomar voltar à MESMA nota/tela.
      etapaAntesPausa: estado.pausado
        ? (estado.etapaAntesPausa || estado.etapa)
        : estado.etapa,
      etapa,
      acaoAtual: etapa === 'pausa_tecnica_pedidos' ? estado.acaoAtual : '',
      acaoSolicitadaEm: etapa === 'pausa_tecnica_pedidos' ? estado.acaoSolicitadaEm : 0,
      mensagem: motivo,
    });
    registrar(motivo, 'aviso');
  }

  function pausarPorAutoAbortarDesligado(motivo) {
    const estado = lerEstado();
    if (estado.pausado) return true;
    if (paginaAtual() === 'consulta' && estado.etapa === ETAPA_PRE_CADASTRO) {
      pausarAutomacao(`AutoAbortar desligado: ${motivo} Nenhuma janela de lançamento foi aberta. Corrija a situação e escolha Retomar ou Abortar atual.`, 'pausa_autoabortar');
      atualizarNotaAtual(item => ({ ...item, status: 'pausada_para_analise', detalheStatus: normalizarTexto(motivo) }));
      return true;
    }
    pausarAutomacao(
      `AutoAbortar desligado: ${motivo} A nota e a janela foram preservadas. `
      + 'Use "Baixar HTML desta tela" na janela problemática; depois escolha Retomar ou Abortar atual manualmente.',
      'pausa_autoabortar',
    );
    atualizarNotaAtual((item) => ({
      ...item,
      status: 'pausada_para_analise',
      detalheStatus: normalizarTexto(motivo),
    }));
    return true;
  }

  // Só problemas de indisponibilidade, não notas comprovadamente Receber.
  function ignorarProblemaOuPausar(motivo, opcoes = {}) {
    if (!lerAjustes().autoAbortar) {
      pausarPorAutoAbortarDesligado(motivo);
      return { pausado: true };
    }
    return finalizarNotaAtual('ignorada', motivo, opcoes);
  }

  // =====================================================
  // FALHA DA AUTO APROVAÇÃO — AÇÃO CONFIGURÁVEL
  // =====================================================
  function tratarFalhaAutoAprovacao(motivo, codigo = '') {
    const mensagem = normalizarTexto(motivo) || 'A Auto aprovação da extensão falhou.';
    registrar(`Auto aprovação falhou; aplicando a política AutoAbortar: ${mensagem}`, 'aviso');
    abortarAutomaticamente(`Auto aprovação falhou: ${mensagem}`, { falhaTecnica: codigo !== 'auto_aprovacao_bloqueada_por_limite' });
  }

  function clicarIconeAbrindoJanelaUnica(icone) {
    const abrirOriginal = window.open;
    let capturada = null;

    try {
      window.open = function (url, _alvo, recursos) {
        capturada = abrirOriginal.call(window, url, NOME_JANELA_UNICA, recursos);
        return capturada;
      };

      icone.scrollIntoView({ block: 'center', behavior: 'auto' });
      icone.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      icone.click();
    } finally {
      window.open = abrirOriginal;
    }

    return capturada;
  }

  // =====================================================
  // PRÉ-LANÇAMENTO — PRODUTOS SEM CADASTRO (v0.5.19)
  // A etapa é comum às filas grade/JSON de lançamento. Não mexe na consulta pura.
  // Resultado positivo de falta de cadastro SEMPRE requer confirmação online.
  // =====================================================
  function codigoCadastroPreValido(valor) {
    const texto = String(valor ?? '').trim();
    return /^\d+$/.test(texto) && Number.isSafeInteger(Number(texto)) && Number(texto) > 0;
  }

  function validarDadosCadastroPre(dados, nfKey, agora = Date.now()) {
    if (!dados || dados.versao !== 1 || String(dados.notaFiscalKey) !== String(nfKey)
      || dados.analiseCompleta !== true || dados.origem !== 'json-confronto'
      || !Array.isArray(dados.itens) || !dados.itens.length
      || dados.totalItens !== dados.itens.length || !Number.isFinite(dados.coletadoEm)
      || agora < dados.coletadoEm || agora - dados.coletadoEm >= TTL_CADASTRO_NF_LIMPO_MS) return null;
    if (!dados.itens.every(i => i && (i.semCadastro === true
      ? i.produtoKey === null : i.semCadastro === false && codigoCadastroPreValido(i.produtoKey)))) return null;
    const semCadastro = dados.itens.filter(i => i.semCadastro === true);
    if (dados.totalItensSemCadastro !== semCadastro.length
      || dados.possuiItemSemCadastro !== (semCadastro.length > 0)) return null;
    return { total: dados.itens.length, semCadastro, codigos: dados.itens
      .filter(i => !i.semCadastro).map(i => String(Number(i.produtoKey))) };
  }

  function lerCadastroPreDoCompradores(nfKey, comprador) {
    // Prefere a estrutura atual da aba; se indisponível, usa a ponte v2.8.0.
    const nomes = nomesEmComprador(comprador).map(normalizarComparacao).sort().join('|');
    const coincide = lista => Array.isArray(lista) && lista.map(normalizarComparacao).sort().join('|') === nomes;
    try {
      const diag = window.__clnDiagnosticoItensNf?.(nfKey);
      if (diag?.estado === 'concluido' && diag.dadosItensVigentes === true && coincide(diag.compradores)) {
        const validado = validarDadosCadastroPre(diag.dadosItensNf, nfKey);
        if (validado) return validado;
      }
    } catch (_) { /* a ponte continua disponível */ }
    const candidatos = [];
    for (const [i, chave] of CHAVES_COMPRADORES_PRE_CADASTRO.entries()) {
      try {
        const mapa = JSON.parse((i === 0 ? localStorage : sessionStorage).getItem(chave) || 'null');
        const reg = mapa?.versao === 1 ? mapa.registros?.[nfKey] : null;
        if (!reg || !coincide(reg.compradores) || Number(reg.expiraEm || 0) <= Date.now()) continue;
        const validado = validarDadosCadastroPre(reg.dadosItensNf, nfKey);
        if (validado) candidatos.push({ validado, coletadoEm: reg.dadosItensNf.coletadoEm });
      } catch (_) { /* armazenamento indisponível não é prova */ }
    }
    candidatos.sort((a, b) => b.coletadoEm - a.coletadoEm);
    // Se duas fontes divergirem, consultar novamente em vez de confiar no cache.
    if (candidatos.some(c => c.validado.semCadastro.length)) return null;
    return candidatos[0]?.validado || null;
  }

  function interpretarConfrontoCadastroPre(dados, nfKey) {
    if (String(dados?.nfKey) !== String(nfKey) || !Array.isArray(dados?.itens) || !dados.itens.length) {
      throw new Error('Confronto sem itens faturados confirmados ou NF diferente.');
    }
    const semCadastro = [], codigos = [];
    for (const [indice, item] of dados.itens.entries()) {
      if (!item || typeof item !== 'object' || !item.nfe || typeof item.nfe !== 'object') {
        throw new Error(`Estrutura desconhecida no item faturado ${indice + 1}.`);
      }
      if (item.produtoKey === 0 || item.produtoKey === '0') {
        semCadastro.push({ indice: indice + 1, descricao: normalizarTexto(item.produto || item.produtoDescricao || '') });
      } else if (codigoCadastroPreValido(item.produtoKey)) {
        codigos.push(String(Number(item.produtoKey)));
      } else {
        throw new Error(`Código de produto não comprovado no item faturado ${indice + 1}.`);
      }
    }
    return { total: dados.itens.length, semCadastro, codigos };
  }

  async function consultarCadastroPre(nfKey, controller) {
    const timer = setTimeout(() => controller.abort(), TEMPO_MAXIMO_PRE_CADASTRO_MS);
    try {
      const url = `/flex//erp-app/areas/operacao/recebimento/confronto-nfe-x-pedido/${encodeURIComponent(nfKey)}.action`;
      const resposta = await fetch(url, { method: 'GET', credentials: 'same-origin', cache: 'no-store',
        signal: controller.signal, headers: { Accept: 'application/json, text/plain, */*' } });
      if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
      return interpretarConfrontoCadastroPre(await resposta.json(), nfKey);
    } finally { clearTimeout(timer); }
  }

  function mesmaExecucaoCadastroPre(trabalho, estado, nota) {
    return trabalho && estado.executando && !estado.pausado && estado.modoExecucao === 'lancar'
      && estado.controladorId === ABA_ID && estado.etapa === ETAPA_PRE_CADASTRO
      && trabalho.nfKey === String(nota?.nfKey) && trabalho.indice === estado.indiceAtual
      && trabalho.atualizadoEm === estado.atualizadoEm;
  }

  function cancelarCadastroPre() {
    if (preCadastroEmCurso) preCadastroEmCurso.controller.abort();
    preCadastroEmCurso = null;
  }

  function verificarCadastroAntesDeAbrir(estado, nota, linha) {
    const nfKey = String(nota.nfKey);
    const comprador = compradorDaLinha(linha);
    // Nunca usar um comprador antigo da fila como autorização isolada.
    if (!comprador.pronto) {
      cancelarCadastroPre();
      const inicio = estado.preCadastroEsperaDesde || Date.now();
      if (Date.now() - inicio >= TEMPO_MAXIMO_COMPRADOR_PRE_CADASTRO_MS) {
        abortarAutomaticamente('Pré-lançamento: não foi possível confirmar o comprador da NF.');
      } else if (estado.etapa !== ETAPA_PRE_CADASTRO || !estado.preCadastroEsperaDesde) {
        salvarEstado({ ...estado, etapa: ETAPA_PRE_CADASTRO, preCadastroEsperaDesde: inicio,
          mensagem: `NF ${nota.nota || nfKey}: aguardando confirmação do comprador antes de abrir.` });
      }
      return false;
    }
    if (!comprador.nome && linha.querySelector('.cln-comprador-nfe-celula .cln-comprador-nfe-erro')) {
      cancelarCadastroPre();
      if (estado.etapa !== ETAPA_PRE_CADASTRO) salvarEstado({ ...estado, etapa: ETAPA_PRE_CADASTRO });
      abortarAutomaticamente('Pré-lançamento: a extensão não conseguiu confirmar os compradores da NF.');
      return false;
    }
    if (!comprador.nome || !compradorEstaSelecionado(comprador.nome)) {
      cancelarCadastroPre();
      finalizarNotaAtual('ignorada', `NF ${nota.nota || nfKey}: sem comprador identificado ou selecionado. Nenhum lançamento aberto.`, { marcarVerificada: false });
      return false;
    }
    if (nota.comprador !== comprador.nome) {
      cancelarCadastroPre();
      atualizarNotaAtual(item => ({ ...item, comprador: comprador.nome }));
      return false;
    }
    let resultado = null;
    if (mesmaExecucaoCadastroPre(preCadastroEmCurso, estado, nota)) {
      if (!preCadastroEmCurso.terminou) return false;
      const trabalho = preCadastroEmCurso;
      preCadastroEmCurso = null;
      if (trabalho.erro) {
        registrar(`Detalhe da falha na consulta pré-lançamento da NF ${nfKey}: ${trabalho.erro}`, 'aviso');
        abortarAutomaticamente('Pré-lançamento: não foi possível confirmar o cadastro dos itens. Consulte o histórico.');
        return false;
      }
      resultado = trabalho.resultado;
    } else {
      cancelarCadastroPre();
      const cache = lerCadastroPreDoCompradores(nfKey, comprador.nome);
      // A célula deve comprovar que a estrutura nova estava presente na última pintura.
      const celula = linha.querySelector('.cln-comprador-nfe-celula');
      const divergenciaAnterior = lerRelatorioDivergencias()[nfKey]?.tipos?.includes('sem_produtos_cadastrados');
      if (!divergenciaAnterior && cache && !cache.semCadastro.length && cache.codigos.length
        && celula?.dataset.clnItensNfCompleto === '1'
        && celula.dataset.clnItensNfSemCadastro === '0'
        && Number(celula.dataset.clnItensNfTotal) === cache.total) return cache;
      const pronto = salvarEstado({ ...estado, etapa: ETAPA_PRE_CADASTRO,
        preCadastroEsperaDesde: 0, mensagem: `NF ${nota.nota || nfKey}: conferindo cadastro dos itens na Bluesoft antes de abrir.` });
      const trabalho = { nfKey, indice: pronto.indiceAtual, atualizadoEm: pronto.atualizadoEm,
        controller: new AbortController(), terminou: false, resultado: null, erro: '' };
      preCadastroEmCurso = trabalho;
      consultarCadastroPre(nfKey, trabalho.controller).then(resultado => {
        trabalho.resultado = resultado;
      }).catch(erro => {
        trabalho.erro = normalizarTexto(erro?.name === 'AbortError' ? 'tempo limite ou consulta cancelada' : erro?.message || erro) || 'falha de consulta';
      }).finally(() => { trabalho.terminou = true; });
      return false;
    }
    // Se a nota atual não tem NENHUM produto cadastrado, a regra de comprador
    // não pode ser comprovada pelo nome antigo. Não gerar divergência de despesas.
    if (!resultado.codigos.length) {
      finalizarNotaAtual('ignorada', `NF ${nota.nota || nfKey}: nenhum produto cadastrado para confirmar comprador. Nenhum lançamento aberto.`, { marcarVerificada: false });
      return false;
    }
    if (resultado.semCadastro.length) {
      const exemplos = resultado.semCadastro.slice(0, 3).map(i => i.descricao || `item ${i.indice}`).join('; ');
      const motivo = `Sem produtos cadastrados: ${resultado.semCadastro.length}/${resultado.total} item(ns) faturado(s) na NF ${nota.nota || nfKey}. ${exemplos}${resultado.semCadastro.length > 3 ? '; outros itens' : ''}. Confirmado na Bluesoft antes de abrir o lançamento.`;
      // Registro explícito: o tipo também entra no relatório WhatsApp e na edição manual.
      registrarDivergenciaNota('sem_produtos_cadastrados', nota);
      abortarAutomaticamente(motivo);
      return false;
    }
    return resultado;
  }

  function abrirNotaAtual() {
    if (paginaAtual() !== 'consulta') return;
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    if (janelaNota && !janelaNota.closed) {
      if (ficouEstavel('janela_anterior_aberta', `${estado.indiceAtual}|${nota.nfKey}`, TEMPO_MAXIMO_CORRECAO_PEDIDOS)) {
        pausarFalhaTecnicaPedidos('A janela anterior continua aberta. Confira e feche a janela antes de abrir outra NF.');
        return;
      }
      try {
        janelaNota.focus();
      } catch {
        // A janela continua sendo acompanhada pelo armazenamento compartilhado.
      }
      return;
    }

    const linha = linhaPeloNfKey(nota.nfKey);

    // CANCELADA ANTES DE LANÇAR — FILA MAPEADA
    // Esta verificação acontece ANTES de procurar/clicar o ícone da nota.
    if (linha && estadoDaLinhaConsultaJson(linha).canceladaSefaz) {
      finalizarNotaAtual(
        'abortada',
        `NF ${nota.nota || nota.nfKey} está cancelada na consulta da Bluesoft. Abortada antes de tentar lançar.`,
        { cancelamentoConfirmado: true },
      );
      return;
    }

    // Segunda protecao, no instante da abertura. Tambem cobre a fila mapeada
    // e o caso de outro operador ter mudado o status enquanto a NF aguardava.
    if (linha && pularNotaSeJaReceberNaConsulta(linha)) return;

    const icone = linha ? iconeNotaDaLinha(linha) : null;
    if (!linha || !icone) {
      // A NF desapareceu da consulta antes de abrir: não vamos repetir/aguardar.
      // Ausência NÃO é prova de que tenha sido recebida. Registra ignorada.
      ignorarProblemaOuPausar(
        `NF ${nota.nota || nota.nfKey} indisponível antes de abrir (linha ou ícone ausente na grade). Sem recebimento confirmado.`);
      return;
    }

    // Só depois das proteções existentes de status/identidade/disponibilidade.
    const cadastroConfirmado = estado.modoExecucao === 'lancar' ? verificarCadastroAntesDeAbrir(estado, nota, linha) : null;
    if (estado.modoExecucao === 'lancar' && !cadastroConfirmado) return;
    const totalFaturados = Number.isSafeInteger(cadastroConfirmado?.total) && cadastroConfirmado.total > 0 ? cadastroConfirmado.total : null;

    // Abrir NÃO é confirmação: memória somente na conclusão comprovada.

    const solicitadaEm = Date.now();
    salvarEstado({
      ...estado,
      etapa: 'abrindo_tela_recebimento',
      crfExec: {...(crfExecAtual(estado, nota) ? {...crfExecAtual(estado,nota),totalizacaoOk:false,pedidoVarredura:null,autorizacao:null,selecao:null} : crfNovo(estado,nota)), totalFaturados},
      preCadastroEsperaDesde: 0,
      mensagem: `Abrindo ${nota.nota || `nfKey ${nota.nfKey}`} — comprador: ${nota.comprador}.`,
      nfKeyAtual: nota.nfKey,
      aberturaSolicitadaEm: solicitadaEm,
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      ultimaTela: '',
      alertaSistema: '',
    });
    atualizarNotaAtual((item) => ({
      ...item,
      status: 'abrindo',
      detalheStatus: 'Aguardando a Bluesoft responder.',
    }));
    registrar(`Abrindo a nota ${nota.nota || nota.nfKey} para ${nota.comprador}.`, 'info');

    try {
      janelaNota = clicarIconeAbrindoJanelaUnica(icone);
      // Registra o nfKey logo na abertura: sobrevive à navegação para
      // prosseguirDosItensDePatrimonio.action?conversationId=..., sem depender
      // do nome da rota ou de um campo oculto que pode desaparecer.
      registrarIdentidadeNaJanela(janelaNota, nota.nfKey, solicitadaEm);
    } catch (erro) {
      falharEtapa('abrir_recebimento', `O clique no ícone falhou: ${erro.message || erro}`);
    }
  }

  function etapaSeguraParaRetomar(estado) {
    if (estado.liberacaoRomaneioId) return 'aguardando_fechamento_romaneio';
    const anterior = estado.etapaAntesPausa || '';
    if (etapaTecnicaAdiavel(estado.etapa) || estado.etapa === 'pausa_seguranca_adiamento') {
      if (anterior === 'proxima_nota' || anterior === 'repetir_abertura' || anterior === 'fila_mapeada') return anterior;
      return anterior || 'retomado_usuario';
    }
    if (estado.etapa === 'pausa_autoabortar' || estado.etapa === 'pausado_usuario'
      || estado.etapa === 'pausa_removida_versao_antiga') {
      if (paginaAtual() === 'consulta' && estado.modoFila === 'chaves_json'
        && ['pesquisando_chave', 'aguardando_comprador_chave'].includes(anterior)) {
        return 'pesquisando_chave'; // Reconsulta a MESMA chave sem abrir diretamente uma NF cujo comprador falhou.
      }
      if (paginaAtual() === 'consulta' && anterior === 'abrindo_tela_recebimento'
        && (!janelaNota || janelaNota.closed)) return 'repetir_abertura';
      if (anterior && anterior !== 'pausa_autoabortar' && anterior !== 'pausado_usuario') return anterior;
      return 'proxima_nota';
    }
    return ['proxima_nota', 'pausa_seguranca'].includes(estado.etapa)
      ? 'proxima_nota'
      : 'retomado_usuario';
  }

  function iniciarFila() {
    if (paginaAtual() !== 'consulta') {
      alertaDoRobo('Inicie a fila pela tela principal da consulta de NF-e.');
      return;
    }

    let estado = lerEstado();
    if (!estado.fila.length) {
      mapearFila();
      estado = lerEstado();
    }
    if (!estado.fila.length) return;
    if (estado.indiceAtual >= estado.fila.length) {
      alertaDoRobo('Esta fila já terminou. Clique em “Mapear” para criar uma nova.');
      return;
    }
    if (estado.executando && estado.pausado) {
      alternarPausa(); // "Iniciar fila" não reinicia nota que está em inspeção.
      return;
    }

    const somenteConsulta =
      estado.modoFila === 'chaves_json' &&
      estado.modoExecucao === 'consulta';
    const selecao = lerSelecaoCompradores();
    if (!somenteConsulta && !catalogoAtivoCrf()) { alertaDoRobo('Atualize o catálogo no módulo Compradores (S) antes de iniciar.'); return; }
    if (!somenteConsulta && !nomesDisponiveisCompradores().some(compradorEstaSelecionado)) {
      alertaDoRobo('Nenhum comprador selecionado para lançamento. Marque pelo menos um comprador antes de iniciar.');
      return;
    }

    salvarEstado({
      ...estado,
      executando: true,
      pausado: false,
      controladorId: ABA_ID,
      etapa: ['fila_mapeada', 'pausado_usuario', 'pausa_seguranca', 'retomado_usuario'].includes(estado.etapa)
        ? 'proxima_nota'
        : estado.etapa,
      mensagem:
        somenteConsulta
          ? 'Modo consulta iniciado. Pesquisando uma chave por vez sem abrir recebimento.'
          : 'Fila iniciada. Abrindo uma nota por vez.',
    });

    registrar(
      somenteConsulta
        ? 'Fila JSON iniciada em modo SOMENTE CONSULTA.'
        : 'Fila iniciada pelo usuário.',
      'sucesso'
    );

    if (somenteConsulta) {
      agendarPulsoConsultaJson(30);
    } else {
      monitorar();
    }
  }

  function alternarPausa() {
    if (timerConsultaRapidaJson) {
      window.clearTimeout(timerConsultaRapidaJson);
      timerConsultaRapidaJson = null;
    }

    const estado = lerEstado();
    if (!estado.fila.length || estado.indiceAtual >= estado.fila.length) return;
    if (estado.pausado && etapaTecnicaAdiavel(estado.etapa) && podeAdiarFalhaTecnicaPedidos()) {
      if (paginaAtual() === 'consulta' && estado.controladorId !== ABA_ID) salvarEstado({ ...estado, controladorId: ABA_ID });
      // Na janela da nota o controlador observará a mesma pausa e a opção ativa.
      // Não reinicia o watchdog nem repete a ação de recuperação.
      if (paginaAtual() !== 'consulta') {
        registrar('Adiamento solicitado; a consulta principal precisa estar aberta para confirmar o fechamento e avançar.', 'info');
      }
      monitorar();
      return;
    }
    const vaiPausar = !estado.pausado;
    const execRetomar = crfExecAtual(estado);
    const retomarLeitura = !vaiPausar && estado.etapa === 'varredura_tecnica_encerrada' && execRetomar?.pedidoVarredura
      ? { ...execRetomar, retomarLeituraId: execRetomar.pedidoVarredura.id } : estado.crfExec;
    cancelarCadastroPre();
    salvarEstado({
      ...estado,
      executando: true,
      pausado: vaiPausar,
      crfExec: retomarLeitura,
      etapa: vaiPausar ? 'pausado_usuario' : etapaSeguraParaRetomar(estado),
      recuperacaoPedidos: !vaiPausar && estado.recuperacaoPedidos
        ? { ...estado.recuperacaoPedidos, aguardandoDesde: Date.now() } : estado.recuperacaoPedidos,
      etapaAntesPausa: vaiPausar ? estado.etapa : '',
      preCadastroEsperaDesde: 0,
      acaoSolicitadaEm: !vaiPausar && estado.acaoAtual ? Date.now() : estado.acaoSolicitadaEm,
      // Uma espera antiga expiraria imediatamente após inspeção manual; só
      // zeramos o relógio quando a própria pesquisa será reiniciada.
      pesquisaChaveIniciadaEm: !vaiPausar && paginaAtual() === 'consulta'
        && etapaSeguraParaRetomar(estado) === 'pesquisando_chave'
        && ['pesquisando_chave', 'aguardando_comprador_chave'].includes(estado.etapaAntesPausa)
        ? 0 : estado.pesquisaChaveIniciadaEm,
      pesquisaChaveEnterEm: !vaiPausar && paginaAtual() === 'consulta'
        && etapaSeguraParaRetomar(estado) === 'pesquisando_chave'
        && ['pesquisando_chave', 'aguardando_comprador_chave'].includes(estado.etapaAntesPausa)
        ? 0 : estado.pesquisaChaveEnterEm,
      aberturaSolicitadaEm: !vaiPausar && etapaSeguraParaRetomar(estado) === 'repetir_abertura'
        ? 0 : !vaiPausar && etapaSeguraParaRetomar(estado) === 'abrindo_tela_recebimento'
          ? Date.now() : estado.aberturaSolicitadaEm,
      controladorId: paginaAtual() === 'consulta' && !vaiPausar ? ABA_ID : estado.controladorId,
      alertaSistema: vaiPausar ? estado.alertaSistema : '',
      alertaEm: vaiPausar ? estado.alertaEm : '',
      mensagem: vaiPausar ? 'Fila pausada pelo usuário.' : 'Fila retomada pelo usuário.',
    });
    registrar(vaiPausar ? 'Fila pausada.' : 'Fila retomada.', 'info');
    monitorar();
  }

  function abortarAtualManualmente() {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;
    const confirmou = window.confirm(
      `Abortar somente esta nota e seguir para a próxima?\n\n${nota.nota || nota.nfKey} — ${nota.comprador}`,
    );
    if (!confirmou) return;
    const avaliacaoGrade = paginaAtual() === 'consulta' ? avaliacaoPopupAtual(nota) : lerAvaliacaoGrade();
    if (paginaAtual() === 'consulta' && janelaNota && !janelaNota.closed) {
      try { janelaNota.close(); } catch {}
      if (!janelaNota.closed) { alertaDoRobo('Feche a janela da NF atual antes de abortar. A fila não avançou.'); return; }
      janelaNota = null;
    }
    const resultado = finalizarNotaAtual('abortada', 'Abortada manualmente pelo usuário.', { forcarAvancoManual: true, avaliacaoGrade });
    if (paginaAtual() !== 'consulta' && resultado && !resultado.terminou) {
      window.setTimeout(() => window.close(), 250);
    }
  }

  function concluirAtualManualmente() {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;
    const confirmou = window.confirm(
      `Você realmente terminou esta nota manualmente na Bluesoft?\n\n${nota.nota || nota.nfKey} — ${nota.comprador}\n\nO robô marcará esta nota como concluída e seguirá a fila.`,
    );
    if (!confirmou) return;
    const resultado = finalizarNotaAtual('concluida', 'Concluída manualmente pelo usuário.');
    if (paginaAtual() !== 'consulta' && resultado && !resultado.terminou) {
      window.setTimeout(() => window.close(), 250);
    }
  }

  function reiniciarControle() {
    if (timerConsultaRapidaJson) {
      window.clearTimeout(timerConsultaRapidaJson);
      timerConsultaRapidaJson = null;
    }

    const confirmou = window.confirm(
      'Limpar apenas o controle local desta fila? Isso não desfaz nada que já tenha sido feito na Bluesoft.',
    );
    if (!confirmou) return;
    cancelarCadastroPre();
    salvarEstado({ ...ESTADO_INICIAL });
    registrar('Controle local da fila reiniciado.', 'aviso');
  }

  function erroFatalDaPagina() {
    const titulo = normalizarComparacao(document.title);
    const texto = normalizarComparacao(document.body?.innerText || '').slice(0, 12000);
    const conjunto = `${titulo} ${texto}`;
    const sinais = [
      'http status 500',
      'http status 502',
      'http status 503',
      'internal server error',
      'bad gateway',
      'gateway timeout',
      'service unavailable',
      'erro interno do servidor',
      'the request could not be satisfied',
      'nao foi possivel completar a operacao',
      'nonuniqueobjectexception',
    ];
    return sinais.find((sinal) => conjunto.includes(sinal)) || '';
  }

  function carregamentoVisivel() {
    const seletores = [
      '.waiting',
      '.blockUI.blockOverlay',
      '.blockUI.blockMsg',
      '.loading:not(.ng-hide)',
      '.loading-overlay',
      '.spinner:not(.ng-hide)',
      '[data-loading="true"]',
    ];
    return seletores.some((seletor) => (
      Array.from(document.querySelectorAll(seletor)).some(elementoVisivel)
    ));
  }

  function mensagemErroVisivel() {
    const seletores = [
      '.errorBox li',
      '.alert-danger',
      '.alert-error',
      '.validation-summary-errors li',
      '.ui-state-error',
    ];
    const mensagens = seletores.flatMap((seletor) => (
      Array.from(document.querySelectorAll(seletor))
        .filter(elementoVisivel)
        .map((elemento) => normalizarTexto(elemento.textContent))
        .filter(Boolean)
    ));
    return [...new Set(mensagens)].join(' | ');
  }

  function assinaturaElementos(elementos) {
    return elementos.filter(Boolean).map((elemento) => {
      if (elemento instanceof HTMLInputElement) {
        return `${elemento.id}|${elemento.name}|${elemento.type}|${elemento.value}|${elemento.checked}|${elemento.disabled}`;
      }
      if (elemento instanceof HTMLSelectElement) {
        return `${elemento.id}|${elemento.name}|${elemento.value}|${elemento.selectedIndex}|${elemento.disabled}`;
      }
      if (elemento instanceof HTMLTextAreaElement) {
        return `${elemento.id}|${elemento.name}|${elemento.value}|${elemento.disabled}`;
      }
      return `${elemento.id}|${normalizarTexto(elemento.textContent)}|${elemento.disabled || false}`;
    }).join('¦');
  }

  function ficouEstavel(chave, assinatura, tempoMinimo) {
    const agora = Date.now();
    const registro = estabilidadePorChave.get(chave);

    if (!registro || registro.assinatura !== assinatura) {
      estabilidadePorChave.set(chave, {
        assinatura,
        desde: agora,
        ultimoUso: agora,
      });

      // Proteção simples para não deixar o Map crescer indefinidamente
      // por causa de chaves dinâmicas de notas já encerradas.
      if (estabilidadePorChave.size > 250) {
        const antigos = [...estabilidadePorChave.entries()]
          .sort((a, b) => (a[1].ultimoUso || 0) - (b[1].ultimoUso || 0))
          .slice(0, estabilidadePorChave.size - 200);
        antigos.forEach(([chaveAntiga]) => estabilidadePorChave.delete(chaveAntiga));
      }

      return false;
    }

    registro.ultimoUso = agora;
    return agora - registro.desde >= tempoMinimo;
  }

  function botaoPronto(botao) {
    return Boolean(
      botao
      && elementoVisivel(botao)
      && !botao.disabled
      && botao.getAttribute('aria-disabled') !== 'true'
      && !botao.classList.contains('disabled')
      && !carregamentoVisivel()
    );
  }

  function clicarElemento(elemento) {
    if (!elemento) throw new Error('Elemento não encontrado para o clique.');
    elemento.scrollIntoView({ block: 'center', behavior: 'auto' });
    elemento.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    elemento.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    elemento.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    elemento.click();
  }

  function solicitarAcao(chaveAcao, etapaFalha, mensagem, elemento) {
    const estado = lerEstado();
    const acaoPedidos = etapaFalha.startsWith('correcao_pedidos_') || etapaFalha === 'selecao_pedidos';
    if (estado.acaoAtual === chaveAcao) {
      if (Date.now() - Number(estado.acaoSolicitadaEm || 0) >= (acaoPedidos ? TEMPO_MAXIMO_CORRECAO_PEDIDOS : TEMPO_MAXIMO_TRANSICAO)) {
        if (acaoPedidos) { pausarFalhaTecnicaPedidos(`A Bluesoft não confirmou: ${mensagem}`); return false; }
        falharEFechar(etapaFalha, `A Bluesoft não mudou de tela após: ${mensagem}`);
      }
      return false;
    }
    if (!botaoPronto(elemento)) return false;

    salvarEstado({
      ...estado,
      etapa: `executando_${etapaFalha}`,
      mensagem,
      acaoAtual: chaveAcao,
      acaoSolicitadaEm: Date.now(),
      acaoDocumentoId: ABA_ID,
      aberturaSolicitadaEm: 0,
    });
    registrar(mensagem, 'info');
    try {
      clicarElemento(elemento);
      return true;
    } catch (erro) {
      if (acaoPedidos) { pausarFalhaTecnicaPedidos(`Resultado do clique desconhecido: ${erro.message || erro}`); return false; }
      falharEFechar(etapaFalha, `O clique falhou: ${erro.message || erro}`);
      return false;
    }
  }

  function detectarTelaDoFluxo() {
    const pagina = paginaAtual();
    if (pagina === 'status_recebimento') return 'status_recebimento';
    if (pagina === 'divergencia_financeira') return 'divergencia_financeira';

    // A Bluesoft pode exibir o romaneio final sem trocar a URL genérica do
    // recebimento. Por isso, a identificação principal é feita pelo conteúdo.
    const formRomaneio = document.querySelector('#formRomaneio[action*="salvarRomaneio"]');
    const salvarRomaneio = document.querySelector('#btnSalvarRomaneioMantendoNaMesmaTela');
    if (formRomaneio && salvarRomaneio) return 'final_romaneio';

    // A rota "prosseguirDosItensDePatrimonio" também funciona como passagem
    // para telas opcionais. Ela só é final quando o conteúdo acima comprova.
    if (document.querySelector('#formDivergencia[action*="salvarDivergencia"]')
      && document.querySelector('#statusDivergenciaNotaFiscalKey')
      && document.querySelector('#btn-prosseguir')) return 'divergencia_itens';

    // Use Ctrl + F e procure por: DETECCAO POR CONTEUDO EM QUALQUER ROTA
    //
    // Não bloqueamos mais a análise por URL. Se estamos na janela única da nota,
    // as etapas abaixo são reconhecidas pelos formulários/botões presentes no DOM.
    // Isso permite que a Bluesoft troque o endereço durante o lançamento sem
    // interromper o robô.
    if (pagina === 'consulta') return '';

    // Use Ctrl + F e procure por: NOTA INDISPONIVEL PARA RECEBIMENTO
    // A Bluesoft pode manter a URL prosseguirComRecebimento.action, porém
    // devolver a página completa de consulta da Nota Fiscal quando a nota
    // já não pode mais ser recebida por esta janela. A assinatura abaixo é
    // propositalmente específica: formulário de consulta + abas da NF e
    // ausência dos formulários conhecidos do fluxo ativo.
    const formConsultaNotaFiscal = document.querySelector('#formConsultaNotaFiscal');
    const abasConsultaNotaFiscal = document.querySelector('#tab');
    const possuiFormularioAtivoRecebimento = Boolean(
      document.querySelector(
        '#formSelecionarCfop, #formRodape, #formConhecimentoTransporte, '
        + '#formPedidos, #formExibePedidos, #formEditarItem, #formTotalizacao, '
        + '#formRomaneio, #formDivergencia, #formItensBloqueados, '
        + '#formExibePedidosDivergentes, #formExibeItensNaoPedidos'
      )
    );
    if (formConsultaNotaFiscal && abasConsultaNotaFiscal && !possuiFormularioAtivoRecebimento) {
      return 'nota_indisponivel_recebimento';
    }

    // Depois de Vincular pedido(s), os itens podem não pertencer aos pedidos.
    // Na primeira ocorrência com pedido(s) identificável(is), tentamos voltar,
    // desvincular os pedidos e entregar novamente à extensão de seleção.
    // A segunda ocorrência não repete a correção.
    if (document.querySelector('#formExibeItensNaoPedidos')
      && document.querySelector('#tabelaItensNaoPedidos tbody tr')
      && document.querySelector('#btn-prosseguir-itens-nao-encontrados')) return 'itens_nao_encontrados';

    // Há duas variações de divergência de regra fiscal na Bluesoft.
    //
    // 1) "Prosseguir com regras diferentes": tenta uma única vez. A Bluesoft
    //    reprocessa e volta para o começo do recebimento. Se esta mesma tela
    //    reaparecer depois, ou se o próprio clique devolver a mensagem de
    //    divergência ainda existente, a nota atual deve ser abortada.
    if (document.querySelector('#formExibePedidosDivergentes')
      && document.querySelector('#divergenciasRegrasFiscais')
      && document.querySelector('#btnProsseguirComRegraDiferente')) {
      return 'divergencia_regras_fiscais_regra_diferente';
    }

    // 2) Variação já conhecida com "Reprocessar Todos os Pedidos".
    if (document.querySelector('#formExibePedidosDivergentes')
      && document.querySelector('#btnReprocessarPedidos')
      && document.querySelector('.legenda-cores-divergencia-regra-fiscal')) return 'divergencia_regras_fiscais';

    // Itens bloqueados porque a diferença entre custo e preço de venda ficou
    // acima do percentual permitido. A política é escolhida ANTES da fila:
    // abortar automaticamente ou pausar para decisão. Fornecedores gravados
    // como "sempre liberar" continuam avançando automaticamente.
    if (document.querySelector('#formItensBloqueados')
      && document.querySelector('#tabelaItensBloquedos tbody tr')
      && document.querySelector('button[onclick*="prosseguirParaTotalizacao"]')) {
      return 'itens_bloqueados_custo_preco';
    }

    if (document.querySelector('#formTotalizacao') && document.querySelector('#tabelaTotalizacao')) return 'totalizacao';
    if (document.querySelector('#formEditarItem') && document.querySelector('#btnProsseguirDoItemPedido')) return 'itens_impostos';
    if (document.querySelector('#formExibePedidos') && document.querySelector('#btnProsseguirParaEditarItens')) return 'pedidos_vinculados';

    // Use Ctrl + F e procure por: PEDIDOS VINCULADOS VAZIOS
    // Há um estado da Bluesoft em que a página mostra apenas o título
    // "Pedidos vinculados", sem grade, sem pedidoKeys, sem botão Vincular e
    // sem Prosseguir. Neste caso não existe pedido apresentado ao robô para
    // tentar vínculo nesta tela. A busca nativa ainda precisa ser executada.
    const formExibePedidos = document.querySelector('#formExibePedidos');
    const possuiPedidoVinculado = Boolean(document.querySelector('#dadosPedidos tbody tr'));
    const possuiTelaSelecaoPedidos = Boolean(document.querySelector('#formPedidos input[name="pedidoKeys"], #formPedidos #btnVincular'));
    const botaoVincularOutrosPedidos = Array.from(document.querySelectorAll('button'))
      .find((botao) => String(botao.getAttribute('onclick') || '').includes('vincularOutrosPedidos'));
    if (formExibePedidos
      && !possuiPedidoVinculado
      && !document.querySelector('#btnProsseguirParaEditarItens')
      && !possuiTelaSelecaoPedidos
      && botaoVincularOutrosPedidos) return 'pedidos_sem_pedido';

    if (document.querySelector('#formPedidos') && document.querySelector('#btnVincular')) return 'selecao_pedidos';
    if (document.querySelector('#formConhecimentoTransporte')) return 'frete';

    // Use Ctrl + F e procure por: RODAPE CALCULO IMPOSTO
    // Algumas NFs chegam a uma tela intermediária que possui somente o
    // #formRodape ("Cálculo do imposto") e o #btnProsseguir. Ela não contém
    // #formSelecionarCfop, portanto não é a tela inicial de dados básicos.
    // É uma etapa normal do fluxo e deve ser avançada automaticamente.
    if (document.querySelector('#formRodape[action*="preencheRodape"]')
      && document.querySelector('#btnProsseguir[onclick*="prosseguirDoPreencheRodape"]')
      && !document.querySelector('#formSelecionarCfop')) {
      return 'rodape_calculo_imposto';
    }

    if (document.querySelector('#formSelecionarCfop') && document.querySelector('#formRodape')) return 'dados_basicos';
    return 'recebimento_desconhecido';
  }

  function reconhecerTelaNoEstado(tela, mensagem) {
    const estado = lerEstado();
    if (estado.ultimaTela === tela) return estado;
    const atualizado = salvarEstado({
      ...estado,
      ultimaTela: tela,
      divergenciaPendente: tela === 'recebimento_desconhecido' || estado.divergenciaPendente?.tela === tela
        ? estado.divergenciaPendente : null,
      etapa: `tela_${tela}`,
      mensagem,
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      aberturaSolicitadaEm: 0,
    });
    registrar(`Tela reconhecida: ${tela.replaceAll('_', ' ')}.`, 'sucesso');
    return atualizado;
  }

  function nfKeyDaPagina() {
    // Algumas telas finais usam conversationId na URL e não carregam nfKey ali.
    const parametros = new URLSearchParams(location.search);
    const pelaUrl = somenteNumeros(parametros.get('nfKey') || parametros.get('notaFiscalKey'));
    if (pelaUrl) return pelaUrl;

    const campos = Array.from(document.querySelectorAll(
      'input[name="nfKey"], input#nfKey, input[name="notaFiscalKey"], input#notaFiscalKey'
    ));
    const chaves = [...new Set(campos.map(campo => somenteNumeros(campo.value)).filter(Boolean))];
    const estado = lerEstado();
    const esperado = somenteNumeros(estado.nfKeyAtual || notaAtual(estado)?.nfKey);
    if (esperado && chaves.includes(esperado)) return esperado;
    return chaves.length === 1 ? chaves[0] : '';
  }

  // IDENTIDADE PERSISTENTE DA JANELA: sessionStorage é exclusivo do popup.
  // Não depende da URL atual, pois a Bluesoft troca nfKey por conversationId.
  function lerNfKeyRegistradaNaJanela() {
    if (!ehJanelaDoFluxo()) return '';
    try {
      const registro = JSON.parse(sessionStorage.getItem(CHAVE_IDENTIDADE_JANELA) || 'null');
      const chave = somenteNumeros(registro?.nfKey);
      const momento = Number(registro?.aberturaEm || 0);
      if (chave && momento && Date.now() - momento >= 0
        && Date.now() - momento < 12 * 60 * 60 * 1000) return chave;
    } catch {}
    return '';
  }

  function registrarIdentidadeNaJanela(alvo, nfKey, aberturaEm = Date.now()) {
    const chave = somenteNumeros(nfKey);
    if (!alvo || !chave) return false;
    try {
      if (alvo.name !== NOME_JANELA_UNICA) return false;
      alvo.sessionStorage.setItem(CHAVE_IDENTIDADE_JANELA, JSON.stringify({
        nfKey: chave,
        aberturaEm,
      }));
      return true;
    } catch {
      return false; // A URL/DOM continuam como fontes alternativas.
    }
  }

  function memorizarIdentidadeConfirmadaDestaPagina() {
    if (!ehJanelaDoFluxo()) return;
    const estado = lerEstado();
    const esperado = somenteNumeros(estado.nfKeyAtual || notaAtual(estado)?.nfKey);
    const comprovadoNaPagina = nfKeyDaPagina();
    // Nunca gravar na identidade do popup uma NF diferente da fila ativa.
    if (esperado && comprovadoNaPagina === esperado) {
      registrarIdentidadeNaJanela(window, esperado);
    }
  }

  // Use Ctrl + F e procure por: TRAVA DE PROPRIEDADE DA JANELA
  function obterNfKeyDonaDoDocumento() {
    if (paginaAtual() === 'consulta') return '';
    if (nfKeyDonaDoDocumento) return nfKeyDonaDoDocumento;

    const pelaPagina = nfKeyDaPagina();
    nfKeyDonaDoDocumento = pelaPagina || lerNfKeyRegistradaNaJanela();
    return nfKeyDonaDoDocumento;
  }

  function conferirIdentidadeDaNota() {
    if (paginaAtual() === 'consulta') return true;

    const estado = lerEstado();
    const esperado = somenteNumeros(estado.nfKeyAtual || notaAtual(estado)?.nfKey);
    const dona = obterNfKeyDonaDoDocumento();

    const atualNaPagina = nfKeyDaPagina();
    const nfFila = somenteNumeros(notaAtual(estado)?.nfKey);
    if (!esperado || !dona || !nfFila) return false;
    if (esperado === dona && esperado === nfFila && (!atualNaPagina || atualNaPagina === esperado)) return true;
    // Documento ainda pertence à nota da fila, mas o DOM mudou: pause, sem avançar.
    if (dona === esperado) {
      pausarFalhaTecnicaPedidos(`Contexto inconsistente: fila ${nfFila}, janela ${dona}, tela ${atualNaPagina || '?'}.`);
      return false;
    }

    // Esta é uma janela velha de uma nota anterior. Não registramos falha na
    // nota nova e, principalmente, não chamamos finalizarNotaAtual().
    documentoEncerradoParaRobo = true;
    console.warn(
      `[Robô Bluesoft] Janela antiga ignorada. nfKey da janela: ${dona}; nfKey atual da fila: ${esperado}.`,
    );
    window.setTimeout(() => {
      try {
        window.close();
      } catch {
        // A trava acima já impede qualquer nova ação desta janela.
      }
    }, 80);
    return false;
  }

  function valorMonetarioBr(texto) {
    const limpo = normalizarTexto(texto)
      .replace(/R\$/gi, '')
      .replace(/\s/g, '')
      .replace(/\./g, '')
      .replace(',', '.')
      .replace(/[^0-9+\-.]/g, '');
    if (!limpo || !/[0-9]/.test(limpo)) return Number.NaN;
    return Number(limpo);
  }

  function textoDeProblemaDeVinculo() {
    const padroes = [
      'item nao vinculado',
      'itens nao vinculados',
      'produto nao vinculado',
      'produtos nao vinculados',
      'item sem pedido',
      'itens sem pedido',
      'produto sem pedido',
      'produtos sem pedido',
      'item nao encontrado no pedido',
      'itens nao encontrados no pedido',
      'produto nao encontrado no pedido',
      'produtos nao encontrados no pedido',
    ];
    const elementos = Array.from(document.querySelectorAll(
      'h1, h2, h3, h4, h5, h6, .alert, .errorBox li, .warning, .ui-state-error, legend, p, td',
    )).filter(elementoVisivel);
    for (const elemento of elementos) {
      const texto = normalizarTexto(elemento.textContent);
      const comparacao = normalizarComparacao(texto);
      if (padroes.some((padrao) => comparacao.includes(padrao))) return texto;
    }
    return '';
  }

  // =====================================================
  // CORREÇÃO ÚNICA DE PEDIDOS PRÉ-VINCULADOS
  // CTRL + F: CORRECAO_UNICA_PEDIDOS
  // O marcador de tentativa e a fase são persistidos na mesma fila (localStorage)
  // para sobreviver à navegação de tela. Não apaga pedidos da Bluesoft sem
  // comprovar a NF e identificar o pedido exato nas duas telas.
  // =====================================================
  function chaveTentativaCorrecaoPedidos(nfKey) {
    return `${somenteNumeros(nfKey)}:correcao_unica_pedidos_itens_nao_encontrados`;
  }

  function recuperacaoPedidosDaNota(nota, estado = lerEstado()) {
    if (!nota || !estado.recuperacaoPedidos) return null;
    return somenteNumeros(estado.recuperacaoPedidos.nfKey) === somenteNumeros(nota.nfKey)
      ? estado.recuperacaoPedidos
      : null;
  }

  function passouPelaSelecaoPedidos(nota, estado = lerEstado()) {
    return Boolean(nota && somenteNumeros(nota.nfKey)
      && somenteNumeros(estado.nfKeySelecaoPedidosVisitada) === somenteNumeros(nota.nfKey));
  }

  function pedidosIdentificadosNosItensNaoEncontrados() {
    const tabela = document.querySelector('#dadosPedidosSelecionados');
    if (!tabela) return [];
    const ids = Array.from(tabela.querySelectorAll('tbody tr'))
      .flatMap((linha) => Array.from(linha.querySelectorAll('[onclick*="exibirPedido("]')))
      .map((elemento) => String(elemento.getAttribute('onclick') || '').match(/\bexibirPedido\s*\(\s*(\d+)/)?.[1] || '')
      .filter(Boolean);
    return [...new Set(ids)];
  }

  function botoesDesvincularPedido() {
    return Array.from(document.querySelectorAll(
      '#dadosPedidos tbody tr img[onclick*="desvincularPedido"]'
    )).map((elemento) => {
      const onclick = String(elemento.getAttribute('onclick') || '');
      const id = onclick.match(/\bdesvincularPedido\s*\(\s*this\s*,\s*(\d+)\s*\)/)?.[1] || '';
      return { id, elemento };
    });
  }

  // V0.5.27: o mesmo checkbox governa TODAS as pausas técnicas de pedidos.
  // A janela da nota sinaliza a falha; só a consulta controladora avança.
  // Isso impede que uma chamada aninhada em um handler finalize a próxima NF.
  function etapaTecnicaAdiavel(etapa) {
    return ['pausa_tecnica_pedidos', 'correcao_direta_pedidos_insegura',
      'pedido_unico_identidade_divergente', 'pedido_unico_inacessivel',
      'pedido_unico_local_ambiguo', 'pedido_unico_local_nao_persistiu',
      'pedido_unico_erro_local', 'pedido_unico_marcacao_nao_persistiu',
      'pedido_unico_erro_marcacao', 'pedido_busca_inconclusiva',
      'extensao_pedidos_incompativel', 'extensao_financeira_sem_resposta',
      'extensao_financeira_incompativel', 'financeiro_opcao_ausente',
      'falha_tecnica_totalizacao', 'falha_tecnica_custo',
      'extensao_divergencias_ausente', 'varredura_tecnica_encerrada',
      'erro_interno_robo'].includes(etapa);
  }

  function pausarFalhaTecnicaPedidos(mensagem) {
    const estado = lerEstado();
    if (!estado.executando || estado.pausado || !notaAtual(estado)) return;
    cancelarCadastroPre();
    // Uma única gravação: congela a nota, preserva a ação para auditoria e
    // descarta a classificação provisória ANTES de o controlador poder avançar.
    const detalhe = normalizarTexto(mensagem);
    const fila = estado.fila.map((item, i) => i === estado.indiceAtual
      ? { ...item, status: 'pausada_para_analise', detalheStatus: detalhe } : item);
    const motivo = `Falha técnica de pedidos: ${detalhe}`;
    salvarEstado({ ...estado, fila, divergenciaPendente: null, pausado: true,
      etapaAntesPausa: estado.etapa, etapa: 'pausa_tecnica_pedidos',
      mensagem: podeAdiarFalhaTecnicaPedidos()
        ? `${motivo} Adiamento automático solicitado à consulta.`
        : `${motivo} NF preservada; confira a tela e use Retomar. Não repita o X sem confirmação.` });
    registrar(motivo, 'aviso');
  }

  function bloquearAdiamentoTecnico(estado, motivo) {
    // Não drenar a fila inteira se um popup antigo permanecer aberto ou
    // se o navegador não permitir confirmar/fechar a janela controlada.
    fechamentoAdiamentoTecnico = null;
    salvarEstado({ ...estado, etapa: 'pausa_seguranca_adiamento', pausado: true,
      mensagem: `${estado.mensagem} Adiamento não realizado: ${motivo} Feche ou confira a janela do robô antes de retomar.` });
    registrar(`Adiamento técnico bloqueado por segurança: ${motivo}`, 'aviso');
    return true;
  }

  function adiarFalhaTecnicaPeloControlador(estado = lerEstado()) {
    if (paginaAtual() !== 'consulta' || !podeAdiarFalhaTecnicaPedidos() ||
        !estado.executando || !estado.pausado || !etapaTecnicaAdiavel(estado.etapa) ||
        estado.modoExecucao !== 'lancar' || estado.controladorId !== ABA_ID) return false;
    const nota = notaAtual(estado);
    const nf = somenteNumeros(nota?.nfKey);
    const exec = crfExecAtual(estado, nota);
    // Nunca pular uma operação final/varredura possivelmente em andamento.
    if (estado.liberacaoRomaneioId || exec?.autorizacao || estado.ultimaTela === 'final_romaneio' ||
        (exec?.pedidoVarredura && estado.etapa !== 'varredura_tecnica_encerrada')) {
      return bloquearAdiamentoTecnico(estado, 'Há uma liberação ou varredura que precisa ser conferida antes de fechar a janela.');
    }
    if (!nf || somenteNumeros(estado.nfKeyAtual) !== nf ||
        /a janela anterior continua aberta/i.test(normalizarComparacao(estado.mensagem))) {
      return bloquearAdiamentoTecnico(estado, 'A NF atual não é a proprietária comprovada da operação de pedidos.');
    }
    // A mensagem de janela fechada é produzida exclusivamente pelo controlador
    // após observar janelaNota.closed. Permite recuperar também uma pausa da v0.5.26
    // depois de atualizar/recarregar o Tampermonkey (a referência JS se perde).
    const fechadaComprovada = /^falha tecnica de pedidos: a janela fechou antes da confirmacao da operacao de pedidos[.!]/
      .test(normalizarComparacao(estado.mensagem));
    const popup = janelaNota;
    try {
      if (!popup && !fechadaComprovada) {
        return bloquearAdiamentoTecnico(estado, 'A referência da janela atual foi perdida; não é seguro abrir outra por cima dela.');
      }
      if (popup && !popup.closed) {
        if (popup.name !== NOME_JANELA_UNICA) {
          return bloquearAdiamentoTecnico(estado, 'A janela rastreada não é a janela exclusiva do robô.');
        }
        const id = JSON.parse(popup.sessionStorage.getItem(CHAVE_IDENTIDADE_JANELA) || 'null');
        const url = new URL(popup.location.href);
        const nfUrl = somenteNumeros(url.searchParams.get('nfKey') || url.searchParams.get('notaFiscalKey'));
        // Identidade persistente da janela, ou URL se o registro não existe.
        // Não clicamos nem aprovamos nada no popup; somente encerramos a tentativa.
        if ((id?.nfKey && somenteNumeros(id.nfKey) !== nf) || (nfUrl && nfUrl !== nf) ||
            (!id?.nfKey && nfUrl !== nf)) {
          return bloquearAdiamentoTecnico(estado, 'A janela rastreada pertence a outra NF ou não tem identidade confirmada.');
        }
        if (!podeAdiarFalhaTecnicaPedidos()) return false;
        // close() pode concluir de forma assíncrona. Não repetir cliques nem
        // avançar a fila até que o fechamento da janela seja confirmado.
        const tentativa = fechamentoAdiamentoTecnico;
        if (!tentativa || tentativa.popup !== popup || tentativa.nf !== nf || tentativa.indice !== estado.indiceAtual) {
          fechamentoAdiamentoTecnico = { popup, nf, indice: estado.indiceAtual, desde: Date.now() };
          popup.close();
        }
        if (!popup.closed) {
          if (Date.now() - fechamentoAdiamentoTecnico.desde >= TEMPO_FECHAMENTO_ADIAMENTO_MS) {
            return bloquearAdiamentoTecnico(estado, 'O navegador não confirmou o fechamento da janela após 3 segundos.');
          }
          return true;
        }
      }
    } catch (erro) {
      return bloquearAdiamentoTecnico(estado, `Não consegui confirmar/fechar a janela: ${erro.message || erro}`);
    }
    // Releitura após fechar: não consome duas notas se o estado tiver mudado.
    const atual = lerEstado();
    if (atual.indiceAtual !== estado.indiceAtual || somenteNumeros(notaAtual(atual)?.nfKey) !== nf ||
        !atual.executando || !atual.pausado || !etapaTecnicaAdiavel(atual.etapa) ||
        atual.controladorId !== ABA_ID) return true;
    if (!podeAdiarFalhaTecnicaPedidos()) return false;
    janelaNota = null;
    fechamentoAdiamentoTecnico = null;
    const detalhe = normalizarTexto(atual.etapa === 'pausa_tecnica_pedidos'
      ? (notaAtual(atual)?.detalheStatus || atual.mensagem) : atual.mensagem);
    finalizarNotaAtual('adiada_tecnica', `Adiada para revisão futura (falha técnica): ${detalhe}`, { marcarVerificada: false, falhaTecnica: true });
    return true;
  }

  function registrarFalhaCorrecaoPedidos(mensagem, comprovada = false) {
    if (!comprovada) { pausarFalhaTecnicaPedidos(mensagem); return; }
    registrarDivergenciaNota('sem_pedido');
    abortarAutomaticamente(`Correção de pedidos: ${mensagem}`);
  }

  function tratarItensNaoEncontrados() {
    const linhas = Array.from(document.querySelectorAll('#tabelaItensNaoPedidos tbody tr'));
    if (!linhas.length) return;

    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;
    const chaveTentativa = chaveTentativaCorrecaoPedidos(nota.nfKey);
    const recuperacao = recuperacaoPedidosDaNota(nota, estado);

    const descricoes = linhas
      .map((linha) => normalizarTexto(linha.querySelector('td:nth-child(3)')?.textContent))
      .filter(Boolean)
      .slice(0, 2);
    const complemento = descricoes.length ? ` Exemplo: ${descricoes.join(' · ')}.` : '';
    const descricaoProblema = `A Bluesoft mostrou ${linhas.length} item(ns) não encontrado(s) no(s) pedido(s) selecionado(s).${complemento}`;

    // Ao clicar Voltar, a Bluesoft pode manter por instantes este mesmo DOM.
    // Não confundir a tela antiga com uma segunda tentativa.
    const chaveVoltar = `${nota.nfKey}:recuperacao_pedidos:voltar`;
    if (recuperacao?.fase === 'voltando'
      && estado.acaoAtual === chaveVoltar
      && estado.acaoDocumentoId === ABA_ID) return;

    if (passouPelaSelecaoPedidos(nota, estado)) {
      registrarFalhaCorrecaoPedidos(
        `Itens não encontrados depois de passar pela seleção de pedidos; não desfazerei o vínculo. ${descricaoProblema}`, true
      );
      return;
    }

    if (Number(estado.tentativas[chaveTentativa] || 0) >= 1) {
      registrarFalhaCorrecaoPedidos(
        `A tela de itens não encontrados reapareceu depois da única correção permitida. ${descricaoProblema}`
      );
      return;
    }

    const pedidos = pedidosIdentificadosNosItensNaoEncontrados();
    if (!pedidos.length) {
      registrarFalhaCorrecaoPedidos(
        `Não foi possível identificar com segurança os pedidos selecionados para desfazer o vínculo. ${descricaoProblema}`
      );
      return;
    }

    const botaoVoltar = document.querySelector(
      'button[onclick*="visualizarItensNaoPedidos.voltarParaPedidos"]'
    );
    const assinatura = `${nota.nfKey}|${pedidos.join(',')}|${linhas.length}|${Boolean(botaoVoltar)}`;
    if (!ficouEstavel('correcao_pedidos_itens_nao_encontrados', assinatura, 900)) return;
    if (!botaoPronto(botaoVoltar)) {
      registrarFalhaCorrecaoPedidos(
        `Não foi possível encontrar o botão Voltar disponível. ${descricaoProblema}`
      );
      return;
    }

    // O marcador ANTECEDE o clique para impedir múltiplas desvinculações
    // mesmo se o navegador recarregar imediatamente.
    salvarEstado({
      ...estado,
      tentativas: { ...estado.tentativas, [chaveTentativa]: 1 },
      recuperacaoPedidos: {
        nfKey: somenteNumeros(nota.nfKey),
        fase: 'voltando',
        pedidosOriginais: pedidos,
        pedidosRemocaoSolicitada: [],
        pedidoPendente: '',
        iniciadaEm: Date.now(),
      },
    });
    solicitarAcao(
      chaveVoltar,
      'correcao_pedidos_voltar',
      `Itens não encontrados com pedido(s) ${pedidos.join(',')}; voltando uma vez para desvincular e tentar nova análise.`,
      botaoVoltar,
    );
  }

  function tratarDesvinculacaoCorretivaDePedidos() {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    const recuperacao = recuperacaoPedidosDaNota(nota, estado);
    if (!recuperacao || !['voltando', 'desvinculando'].includes(recuperacao.fase)) return false;
    const formPedidosVinculados = document.querySelector('#formExibePedidos');
    if (!formPedidosVinculados) return false;
    const nfForm = somenteNumeros(formPedidosVinculados.querySelector('input[name="nfKey"], input[name="notaFiscalKey"]')?.value);
    if (nfKeyDaPagina() !== somenteNumeros(nota.nfKey) || (nfForm && nfForm !== somenteNumeros(nota.nfKey))) {
      pausarFalhaTecnicaPedidos('Identidade da NF não confirmada na tela de desvinculação.');
      return true;
    }
    if (carregamentoVisivel()) return true;
    const botoes = botoesDesvincularPedido();
    const idsVisiveis = botoes.map((item) => item.id);
    const originais = recuperacao.pedidosOriginais || [];
    const solicitados = recuperacao.pedidosRemocaoSolicitada || [];
    const pendente = recuperacao.pedidoPendente || '';

    // Proteção: nunca clicar X se algum ID não corresponder aos pedidos que
    // a própria tela anterior declarou vinculados à mesma NF.
    if (botoes.some((item) => !item.id || !originais.includes(item.id))) {
      registrarFalhaCorrecaoPedidos(
        'A lista de pedidos vinculados não corresponde à tela anterior. Nenhum pedido adicional foi removido.'
      );
      return true;
    }

    if (pendente && idsVisiveis.includes(pendente)) {
      // Aguardando AJAX/navegação comprovar a retirada do pedido clicado.
      // O watchdog específico da recuperação cobre até 60 segundos.
      return true;
    }

    if (pendente && !idsVisiveis.includes(pendente)) {
      // O desaparecimento temporário do X não comprova a remoção.
      const linhas = Array.from(document.querySelectorAll('#dadosPedidos tbody tr')).filter(l => l.querySelector('td'));
      if (linhas.length !== botoes.length || !document.querySelector('#dadosPedidos')) return true;
      if (!ficouEstavel('correcao_pedidos_confirmar_x', `${nota.nfKey}|${pendente}|${idsVisiveis.join(',')}|${linhas.length}`, 1200)) return true;
      salvarEstado({
        ...estado,
        acaoAtual: '',
        acaoSolicitadaEm: 0,
        recuperacaoPedidos: { ...recuperacao, fase: 'desvinculando', pedidoPendente: '', aguardandoDesde: Date.now() },
      });
      registrar(`A Bluesoft deixou de exibir o pedido ${pendente} entre os vinculados.`, 'info');
      return true;
    }

    if (botoes.some(item => solicitados.includes(item.id))) return true; // retirada anterior ainda não comprovada
    const proximo = botoes.find((item) => !solicitados.includes(item.id));
    if (proximo) {
      const assinatura = `${nota.nfKey}|${idsVisiveis.join(',')}|${solicitados.join(',')}`;
      if (!ficouEstavel('correcao_pedidos_desvincular', assinatura, 700)) return true;
      if (!botaoPronto(proximo.elemento)) return true;

      salvarEstado({
        ...estado,
        recuperacaoPedidos: {
          ...recuperacao,
          fase: 'desvinculando',
          pedidoPendente: proximo.id,
          aguardandoDesde: Date.now(),
          pedidosRemocaoSolicitada: [...solicitados, proximo.id],
        },
      });
      solicitarAcao(
        `${nota.nfKey}:recuperacao_pedidos:desvincular:${proximo.id}`,
        'correcao_pedidos_desvincular',
        `Desvinculando pedido ${proximo.id} pelo X nativo da Bluesoft.`,
        proximo.elemento,
      );
      return true;
    }

    // Se as linhas reaparecerem após clicar no X, não tentar excluir o mesmo
    // pedido indefinidamente.
    if (botoes.length) {
      // Aguarda o watchdog da correção; nunca repete o X.
      return true;
    }

    // Não assumir que a ausência de X prova a exclusão: a linha pode ter
    // voltado sem o ícone, ou o HTML ainda pode estar se montando.
    const naoSolicitados = originais.filter((id) => !solicitados.includes(id));
    const linhasRestantes = Array.from(document.querySelectorAll('#dadosPedidos tbody tr'))
      .filter((linha) => Boolean(linha.querySelector('td')));
    if (naoSolicitados.length || linhasRestantes.length) {
      // Aguarda a montagem completa da lista até o limite específico.
      return true;
    }

    // Nem todo retorno navega automaticamente após excluir a última linha.
    // Caso permaneça em "Pedidos vinculados", usar a ação oficial de voltar
    // à seleção, sem marcar pedido manualmente.
    const botaoVincularOutros = Array.from(document.querySelectorAll('button'))
      .find((botao) => String(botao.getAttribute('onclick') || '').includes('vincularOutrosPedidos'));
    if (botaoVincularOutros && ficouEstavel('correcao_pedidos_vincular_outros',
      `${nota.nfKey}|${solicitados.join(',')}`, 700)) {
      const chaveRetorno = `${nota.nfKey}:recuperacao_pedidos:voltar_selecao`;
      if (estado.acaoAtual !== chaveRetorno && botaoPronto(botaoVincularOutros)) salvarEstado({ ...estado, recuperacaoPedidos: { ...recuperacao, aguardandoDesde: Date.now() } });
      solicitarAcao(
        chaveRetorno,
        'correcao_pedidos_voltar_selecao',
        'Pedidos originais removidos; voltando à seleção para a extensão analisar novamente.',
        botaoVincularOutros,
      );
      return true;
    }

    // Sem caminho de retorno, o watchdog pausa sem avançar a fila.
    return true;
  }

  function conferirRetornoASelecaoAposCorrecao() {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    const recuperacao = recuperacaoPedidosDaNota(nota, estado);
    if (!recuperacao || !['voltando', 'desvinculando'].includes(recuperacao.fase)) return true;

    if (carregamentoVisivel() || !document.querySelector('#formPedidos #btnVincular') || nfKeyDaPagina() !== somenteNumeros(nota.nfKey)) return false;
    if (botoesDesvincularPedido().length || document.querySelector('#formExibePedidos #dadosPedidos tbody tr td')) return false;
    if (!ficouEstavel('retorno_selecao_correcao', `${nota.nfKey}|${recuperacao.pedidoPendente || ''}`, 1200)) return false;
    const originais = recuperacao.pedidosOriginais || [];
    const solicitados = recuperacao.pedidosRemocaoSolicitada || [];
    const naoDesvinculados = originais.filter((id) => !solicitados.includes(id));
    if (naoDesvinculados.length) {
      // V0.5.24 — a Bluesoft pode tentar o único pedido automaticamente,
      // mostrar itens não encontrados e retornar à seleção sem criar vínculo.
      // Só essa combinação comprovada dispensa o X; não é uma liberação geral.
      const nfEsperada = somenteNumeros(nota.nfKey);
      const chaveVoltar = `${nota.nfKey}:recuperacao_pedidos:voltar`;
      const form = document.querySelector('#formPedidos');
      const campos = Array.from(form?.querySelectorAll('input[name="pedidoKeys"]') || []);
      const valor = String(campos[0]?.value || '').trim();
      const numero = valor.split('|')[0];
      const nfForm = somenteNumeros(form?.querySelector('input[name="nfKey"], input[name="notaFiscalKey"]')?.value);
      const analise = form?.querySelector('#bsa-status-analise-pedidos');
      const retornoUnico = recuperacao.fase === 'voltando'
        && (estado.acaoAtual === chaveVoltar || recuperacao.pedidoUnicoRejeitado === numero)
        && Number(estado.tentativas?.[chaveTentativaCorrecaoPedidos(nota.nfKey)] || 0) === 1
        && !passouPelaSelecaoPedidos(nota, estado)
        && originais.length === 1 && solicitados.length === 0 && !recuperacao.pedidoPendente
        && !document.querySelector('#formExibePedidos, #formExibeItensNaoPedidos, [onclick*="desvincularPedido("]')
        && form?.querySelector('#dadosPedidos') && campos.length === 1
        && campos[0].type === 'checkbox' && /^\d+$/.test(numero) && numero === originais[0]
        && (!nfForm || nfForm === nfEsperada);
      if (retornoUnico) {
        // Aguardar a extensão reconhecer a grade atual. O marcador manual
        // representa o pedido único mesmo quando o checkbox está desmarcado.
        if (mensagemErroVisivel() || erroFatalDaPagina()) {
          pausarFalhaTecnicaPedidos('A Bluesoft exibiu erro no retorno do pedido único.');
          return false;
        }
        if (!analise || analise.dataset.finalizado !== '1') return false;
        const provaManual = analise.dataset.tipo === 'manual'
          && analise.dataset.bsaProtocoloPedidos === '2'
          && analise.dataset.nfKey === nfEsperada
          && analise.dataset.quantidadeSelecionados === '1'
          && analise.dataset.pedidosSelecionados === valor;
        if (provaManual) {
          const assinaturaUnico = `${nfEsperada}|${valor}|${analise.dataset.finalizadoEm || ''}|${campos[0].checked}`;
          if (!ficouEstavel('retorno_pedido_unico_rejeitado', assinaturaUnico, 1200)) return false;
          // Mantém a prova para Retomar após pausa por AutoAbortar desligado,
          // que limpa acaoAtual. Revalida a grade inteira antes de qualquer aborto.
          salvarEstado({ ...estado, recuperacaoPedidos: { ...recuperacao, pedidoUnicoRejeitado: numero } });
          registrar(`Pedido único ${numero}: retorno direto após itens não encontrados, sem vínculo para desvincular. Não repetirei a seleção.`, 'info');
          registrarFalhaCorrecaoPedidos(`Sem pedido: único pedido disponível (${numero}) já rejeitado pela Bluesoft por itens não encontrados.${Number.isSafeInteger(recuperacao.itensNaoEncontrados)&&recuperacao.itensNaoEncontrados>0?` A Bluesoft mostrou ${recuperacao.itensNaoEncontrados} item(ns) não encontrado(s) no(s) pedido(s) selecionado(s).`:''}`, true);
          return false; // jamais continuar para a vinculação manual
        }
      }
      registrarFalhaCorrecaoPedidos(
        `A Bluesoft abriu a seleção antes de pedir a desvinculação de todos os pedidos: ${naoDesvinculados.join(',')}.`
      );
      return false;
    }

    salvarEstado({
      ...estado,
      recuperacaoPedidos: { ...recuperacao, fase: 'nova_selecao', pedidoPendente: '' },
    });
    registrar(`Retorno à seleção após desvincular ${solicitados.join(',')}; aguardando análise automática da extensão.`, 'info');
    return true;
  }

  // =====================================================
  // PROSSEGUIR COM REGRAS DIFERENTES — UMA ÚNICA TENTATIVA
  // =====================================================
  function mensagemBloqueioRegraDiferenteVisivel() {
    const trechoEsperado = normalizarComparacao(
      'Há divergências entre o lançamento da nota e a regra encontrada por este lançamento. Favor verificar as divergências antes de avançar com o lançamento',
    );

    const seletores = [
      '.errorBox li',
      '.warningBox li',
      '.alert-danger',
      '.alert-warning',
      '.alert-error',
      '.ui-state-error',
      '.validation-summary-errors li',
    ];

    const elementos = seletores.flatMap((seletor) => (
      Array.from(document.querySelectorAll(seletor)).filter(elementoVisivel)
    ));

    for (const elemento of elementos) {
      const texto = normalizarTexto(elemento.textContent);
      if (normalizarComparacao(texto).includes(trechoEsperado)) return texto;
    }

    // Fallback para versões da Bluesoft que montem a mensagem fora das caixas
    // tradicionais. A frase é longa e específica o bastante para ser segura.
    const textoPagina = normalizarTexto(document.body?.innerText || '');
    if (normalizarComparacao(textoPagina).includes(trechoEsperado)) {
      return 'Há divergências entre o lançamento da nota e a regra encontrada por este lançamento. Favor verificar as divergências antes de avançar com o lançamento.';
    }

    return '';
  }

  function tratarProsseguirComRegraDiferente() {
    if (document.querySelector('#divergenciasRegrasFiscais')) registrarDivergenciaNota('fiscal');
    const botao = document.querySelector('#btnProsseguirComRegraDiferente');
    const area = document.querySelector('#divergenciasRegrasFiscais');
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota || !botao || !area) return;

    const chaveTentativa = `${nota.nfKey}:regra_diferente_ja_prosseguiu`;
    const chaveAcao = `${nota.nfKey}:regra_diferente:prosseguir`;
    const jaTentou = Number(estado.tentativas[chaveTentativa] || 0) >= 1;

    // Esta mensagem significa que a própria Bluesoft recusou o avanço mesmo
    // depois do clique. Não repetimos e não pausamos: abortamos só esta NF.
    const mensagemBloqueio = mensagemBloqueioRegraDiferenteVisivel();
    if (mensagemBloqueio) {
      abortarAutomaticamente(
        `A Bluesoft recusou "Prosseguir com regras diferentes": ${mensagemBloqueio}`,
      );
      return;
    }

    if (jaTentou) {
      // Logo após o primeiro clique a tela antiga ainda pode ficar viva por
      // alguns instantes. Enquanto a navegação está realmente em andamento,
      // apenas aguardamos. Se ela não sair em 15 s, consideramos que falhou.
      const cliqueAindaSaindoDestaTela = estado.acaoAtual === chaveAcao
        && estado.acaoDocumentoId === ABA_ID;

      if (cliqueAindaSaindoDestaTela) {
        const decorrido = Date.now() - Number(estado.acaoSolicitadaEm || 0);
        if (decorrido < 15000) return;

        abortarAutomaticamente(
          'A Bluesoft permaneceu na tela "Prosseguir com regras diferentes" mesmo após a única tentativa permitida.',
        );
        return;
      }

      // Se já houve navegação para o começo e o fluxo inteiro trouxe a NF
      // novamente até esta mesma tela, a tentativa não resolveu o conflito.
      abortarAutomaticamente(
        'A tela "Prosseguir com regras diferentes" reapareceu depois de já ter sido usada uma vez.',
      );
      return;
    }

    const assinatura = [
      normalizarTexto(area.textContent).slice(0, 1800),
      botao.disabled,
      normalizarTexto(botao.textContent),
    ].join('|');

    if (!ficouEstavel('divergencia_regras_fiscais_regra_diferente', assinatura, 1800)) return;
    crfAcumular('fiscal','Regra fiscal diferente: avanço solicitado somente para análise.');

    const clicou = solicitarAcao(
      chaveAcao,
      'divergencia_regras_fiscais_regra_diferente',
      'Divergência fiscal com opção "Prosseguir com regras diferentes"; clicando uma única vez e aguardando a Bluesoft reiniciar o fluxo.',
      botao,
    );
    if (!clicou) return;

    alterarEstado((atual) => ({
      ...atual,
      tentativas: {
        ...atual.tentativas,
        [chaveTentativa]: 1,
      },
    }));
  }

  // Use Ctrl + F e procure por: TRATAR DIVERGENCIAS DE REGRAS FISCAIS
  function tratarDivergenciaRegrasFiscais() {
    if (document.querySelector('.legenda-cores-divergencia-regra-fiscal')) registrarDivergenciaNota('fiscal');
    const botao = document.querySelector('#btnReprocessarPedidos');
    const legenda = document.querySelector('.legenda-cores-divergencia-regra-fiscal');
    const conflitos = document.querySelectorAll('.conflitoRegra').length;
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota || !botao || !legenda) return;

    const chaveTentativa = `${nota.nfKey}:regra_fiscal_ja_reprocessada`;
    const chaveAcao = `${nota.nfKey}:regra_fiscal:reprocessar_pedidos`;
    const jaReprocessou = Number(estado.tentativas[chaveTentativa] || 0) >= 1;

    if (jaReprocessou) {
      // No pequeno intervalo entre o clique e a navegação, a tela antiga ainda
      // pode continuar visível. Neste mesmo documento apenas aguardamos. Se a
      // tela reaparecer depois da navegação, a tentativa realmente falhou.
      const cliqueAindaSaindoDestaTela = estado.acaoAtual === chaveAcao
        && estado.acaoDocumentoId === ABA_ID;
      if (cliqueAindaSaindoDestaTela) return;

      abortarAutomaticamente(
        'As divergências de regras fiscais reapareceram mesmo depois de reprocessar todos os pedidos uma vez.',
      );
      return;
    }

    const assinatura = `${conflitos}|${normalizarTexto(legenda.textContent)}|${botao.disabled}`;
    if (!ficouEstavel('divergencia_regras_fiscais', assinatura, 1800)) return;

    const clicou = solicitarAcao(
      chaveAcao,
      'divergencia_regras_fiscais_reprocessar',
      `Foram detectados ${conflitos || 1} conflito(s) de regra fiscal; clicando uma única vez em Reprocessar Todos os Pedidos.`,
      botao,
    );
    if (!clicou) return;

    alterarEstado((atual) => ({
      ...atual,
      tentativas: {
        ...atual.tentativas,
        [chaveTentativa]: 1,
      },
    }));
  }

  function tratarDadosBasicos() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('dados_basicos_prosseguir', erro);
      return;
    }

    const cfop = document.querySelector('#cfopSelecionadoKey');
    const origem = document.querySelector('#compraDeMercadoriaNacionalizada');
    const botao = document.querySelector('#btnProsseguir');

    // A extensão pode precisar corrigir uma data de saída futura usando
    // alterarDados.action (AJAX). Enquanto esse salvamento estiver em curso,
    // NUNCA enviamos o Prosseguir para a mesma NotaFiscal.
    const raiz = document.documentElement;
    const statusDataSaida = String(raiz.dataset.bsaDataSaidaStatus || '').trim().toLowerCase();
    const detalheDataSaida = normalizarTexto(raiz.dataset.bsaDataSaidaDetalhe || '');
    const dataSaidaAlteradaAutomaticamente = raiz.dataset.bsaDataSaidaAlterada === '1';

    if (['alterando', 'aguardando', 'salvando'].includes(statusDataSaida)) {
      return;
    }

    if (statusDataSaida === 'erro') {
      falharEFechar(
        'dados_basicos_data_saida',
        detalheDataSaida || 'A extensão não conseguiu confirmar a alteração da data de saída.',
      );
      return;
    }

    const elementosAssinatura = [
      document.querySelector('#dataEmissaoText'),
      document.querySelector('#dataSaidaText'),
      document.querySelector('#dataRecebimentoText'),
      cfop,
      origem,
      botao,
    ];
    const assinaturaDataSaida = [
      statusDataSaida,
      raiz.dataset.bsaDataSaidaAlvo || '',
      raiz.dataset.bsaDataSaidaProntoEm || '',
      raiz.dataset.bsaDataSaidaAlterada || '',
    ].join('|');
    const assinatura = `${assinaturaElementos(elementosAssinatura)}¦dataSaida:${assinaturaDataSaida}`;

    // Quando a extensão realmente ALTEROU a data, damos uma janela maior depois
    // da confirmação do AJAX. Isso evita uma segunda requisição concorrente na
    // mesma Conversation/Hibernate da NotaFiscal.
    const tempoEstabilidade = dataSaidaAlteradaAutomaticamente && statusDataSaida === 'pronto'
      ? 5500 // AJAX de data de saída exige espera maior para evitar concorrência
      : 1800;

    if (carregamentoVisivel() || !botao || !ficouEstavel('dados_basicos', assinatura, tempoEstabilidade)) return;

    const cfopSelecionado = Number(somenteNumeros(cfop?.value)) > 0;
    const textoOrigem = normalizarComparacao(origem?.selectedOptions?.[0]?.textContent || '');
    const origemSelecionada = !origem || (
      String(origem.value) !== ''
      && !textoOrigem.includes('selecione')
      && !textoOrigem.includes('definir origem')
    );
    if (!cfopSelecionado || !origemSelecionada) {
      abortarAutomaticamente('A origem da mercadoria não veio selecionada; nenhuma seleção automática foi feita.');
      return;
    }

    const nota = notaAtual();
    solicitarAcao(
      `${nota.nfKey}:dados_basicos:prosseguir`,
      'dados_basicos_prosseguir',
      dataSaidaAlteradaAutomaticamente
        ? 'Data de saída alterada e confirmada; aguardamos a Bluesoft estabilizar e agora vamos Prosseguir.'
        : 'Dados básicos e datas estabilizados; clicando em Prosseguir.',
      botao,
    );
  }

  // =====================================================
  // RODAPÉ / CÁLCULO DO IMPOSTO — VARIAÇÃO SEM SELEÇÃO DE CFOP
  // =====================================================
  function tratarRodapeCalculoImposto() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('rodape_calculo_imposto_prosseguir', erro);
      return;
    }

    const form = document.querySelector('#formRodape[action*="preencheRodape"]');
    const botao = document.querySelector('#btnProsseguir[onclick*="prosseguirDoPreencheRodape"]');
    if (!form || !botao || carregamentoVisivel()) return;

    // A extensão de recebimento também pode corrigir uma data de saída futura
    // nesta variação. Não podemos disparar Prosseguir enquanto alterarDados.action
    // ainda estiver salvando a mesma NF.
    const raiz = document.documentElement;
    const statusDataSaida = String(raiz.dataset.bsaDataSaidaStatus || '').trim().toLowerCase();
    const detalheDataSaida = normalizarTexto(raiz.dataset.bsaDataSaidaDetalhe || '');
    const dataSaidaAlteradaAutomaticamente = raiz.dataset.bsaDataSaidaAlterada === '1';

    if (['alterando', 'aguardando', 'salvando'].includes(statusDataSaida)) return;

    if (statusDataSaida === 'erro') {
      falharEFechar(
        'rodape_calculo_imposto_data_saida',
        detalheDataSaida || 'A extensão não conseguiu confirmar a alteração da data de saída.',
      );
      return;
    }

    const camposPrincipais = [
      document.querySelector('#baseCalculoIcms'),
      document.querySelector('#valorIcms'),
      document.querySelector('#baseCalculoIcmsSt'),
      document.querySelector('#valorCalculoIcmsSt'),
      document.querySelector('#tipoFreteKey'),
      document.querySelector('#valorDoFrete'),
      document.querySelector('#valorTotalProdutos'),
      document.querySelector('#valorTotalNota'),
      botao,
    ].filter(Boolean);

    const assinatura = [
      assinaturaElementos(camposPrincipais),
      `dataSaida:${statusDataSaida}`,
      raiz.dataset.bsaDataSaidaAlvo || '',
      raiz.dataset.bsaDataSaidaProntoEm || '',
      raiz.dataset.bsaDataSaidaAlterada || '',
    ].join('¦');

    const tempoEstabilidade = dataSaidaAlteradaAutomaticamente && statusDataSaida === 'pronto'
      ? 5500 // AJAX de data de saída exige espera maior para evitar concorrência
      : 1800;

    if (!ficouEstavel('rodape_calculo_imposto', assinatura, tempoEstabilidade)) return;

    const nota = notaAtual();
    if (!nota) return;

    solicitarAcao(
      `${nota.nfKey}:rodape_calculo_imposto:prosseguir`,
      'rodape_calculo_imposto_prosseguir',
      dataSaidaAlteradaAutomaticamente
        ? 'Cálculo do imposto estabilizado após a correção da data; clicando em Prosseguir.'
        : 'Cálculo do imposto estabilizado; clicando em Prosseguir.',
      botao,
    );
  }

  function tratarFrete() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('frete_prosseguir', erro);
      return;
    }
    const form = document.querySelector('#formConhecimentoTransporte');
    const botao = document.querySelector('#botaoProsseguir');
    if (!form || !botao || carregamentoVisivel()) return;
    const campos = Array.from(form.querySelectorAll('input, select, textarea'));
    const assinatura = assinaturaElementos([...campos, botao]);
    if (!ficouEstavel('frete', assinatura, 1600)) return;

    const nota = notaAtual();
    solicitarAcao(
      `${nota.nfKey}:frete:prosseguir`,
      'frete_prosseguir',
      'Dados do frete estabilizados; clicando em Prosseguir sem alterar campos.',
      botao,
    );
  }

  // =====================================================
  // PEDIDO ÚNICO APÓS DESVINCULAÇÃO (OU NA SELEÇÃO NORMAL)
  // CTRL + F: PEDIDO_UNICO_SELECAO_MANUAL
  // O analisador da outra extensão pode declarar tipo="manual" quando
  // há exatamente uma alternativa. Isso não significa que a caixa
  // de pedido foi efetivamente marcada, como o HTML de 17/11/2026
  // comprovou. Nesta situação, o robô pode selecionar APENAS o único
  // pedido disponível; com vários pedidos não escolhe arbitrariamente.
  // =====================================================
  function vincularPedidoUnicoComMarcadorManual(analise, checkboxes, botao) {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota || checkboxes.length !== 1) return false;

    const nfEsperada = somenteNumeros(nota.nfKey);
    const nfNoMarcador = somenteNumeros(analise.dataset.nfKey || '');
    const nfNaPagina = somenteNumeros(nfKeyDaPagina());
    if ((nfNoMarcador && nfNoMarcador !== nfEsperada)
      || (nfNaPagina && nfNaPagina !== nfEsperada)) {
      pausarAutomacao(
        'Seleção de pedido único pertence a uma NF diferente da fila; nenhum pedido foi marcado.',
        'pedido_unico_identidade_divergente',
      );
      return true;
    }

    const pedido = checkboxes[0];
    const valorPedido = normalizarTexto(pedido?.value || '');
    const pedidoNumero = valorPedido.split('|')[0];
    if (!/^[0-9]+$/.test(pedidoNumero)
      || pedido.disabled || !elementoVisivel(pedido)) {
      pausarAutomacao(
        'A Bluesoft apresentou um pedido único, mas não foi possível confirmar uma caixa de seleção disponível.',
        'pedido_unico_inacessivel',
      );
      return true;
    }

    // PedidoKeys = pedido|divisao|localEntrega|... segundo a tela capturada.
    // Se o formulário tem opções de entrega, devemos identificar a que
    // corresponde ao pedido; jamais escolher arbitrariamente uma loja.
    const radios = Array.from(document.querySelectorAll(
      '#formPedidos input[type="radio"][name="localEntregaKey"]'
    ));
    const codigoEntrega = valorPedido.split('|')[2] || '';
    const correspondentes = radios.filter((radio) => String(radio.value) === codigoEntrega);
    const radio = correspondentes.length === 1
      ? correspondentes[0]
      : radios.length === 1 ? radios[0] : null;
    if (radios.length && !radio) {
      pausarAutomacao(
        `Pedido único ${pedidoNumero}, mas o local de entrega não pôde ser identificado sem ambiguidade.`,
        'pedido_unico_local_ambiguo',
      );
      return true;
    }

    const faseCorrecao = recuperacaoPedidosDaNota(nota, estado)?.fase || 'selecao_inicial';
    const assinaturaFase = `${nfEsperada}:${faseCorrecao}:${valorPedido}`;
    const tentativas = estado.tentativas || {};

    if (radio && !radio.checked) {
      const chave = `${assinaturaFase}:local_entrega`;
      if (Number(tentativas[chave] || 0) >= 2) {
        pausarAutomacao(
          `Não consegui manter selecionado o local de entrega do pedido ${pedidoNumero}.`,
          'pedido_unico_local_nao_persistiu',
        );
        return true;
      }
      if (!ficouEstavel('pedido_unico_local_entrega', `${assinaturaFase}|${radio.value}`, 500)) return true;
      if (!botaoPronto(radio)) return true;
      salvarEstado({
        ...estado,
        tentativas: { ...tentativas, [chave]: Number(tentativas[chave] || 0) + 1 },
        etapa: 'pedido_unico_local_entrega',
        mensagem: `Pedido único ${pedidoNumero}: selecionando local de entrega ${radio.value}.`,
      });
      registrar(`Pedido único ${pedidoNumero}: selecionando local de entrega ${radio.value}.`, 'info');
      try {
        clicarElemento(radio);
      } catch (erro) {
        pausarAutomacao(`Falha ao marcar o local de entrega do pedido ${pedidoNumero}: ${erro.message || erro}.`,
          'pedido_unico_erro_local');
      }
      return true;
    }

    if (!pedido.checked) {
      const chave = `${assinaturaFase}:marcar_pedido`;
      if (Number(tentativas[chave] || 0) >= 2) {
        pausarAutomacao(
          `A caixa do pedido único ${pedidoNumero} continuou desmarcada após duas tentativas.`,
          'pedido_unico_marcacao_nao_persistiu',
        );
        return true;
      }
      if (!ficouEstavel('pedido_unico_marcacao', `${assinaturaFase}|${radio?.checked ?? 'sem_radio'}`, 450)) return true;
      if (!botaoPronto(pedido)) return true;
      salvarEstado({
        ...estado,
        tentativas: { ...tentativas, [chave]: Number(tentativas[chave] || 0) + 1 },
        etapa: 'pedido_unico_marcando',
        mensagem: `Pedido único ${pedidoNumero}: marcando a caixa para vincular.`,
      });
      registrar(`Marcando o único pedido disponível ${pedidoNumero}.`, 'info');
      try {
        clicarElemento(pedido);
      } catch (erro) {
        pausarAutomacao(`Falha ao marcar o pedido ${pedidoNumero}: ${erro.message || erro}.`,
          'pedido_unico_erro_marcacao');
      }
      return true;
    }

    // Checkbox e loja precisam continuar selecionados após os eventos
    // nativos. O status "manual" e o contador antigo não substituem
    // a confirmação de que o checkbox real está marcado.
    if (radio && !radio.checked) return true;
    if (!botaoPronto(botao)) return true;
    const assinatura = [assinaturaFase, pedido.checked, radio?.checked ?? true,
      analise.dataset.tipo || '', analise.dataset.finalizado || '', botao.disabled].join('|');
    if (!ficouEstavel('pedido_unico_pronto_para_vincular', assinatura, 850)) return true;

    solicitarAcao(
      `${nfEsperada}:pedidos:vincular`,
      'selecao_pedidos',
      `Pedido único ${pedidoNumero} selecionado e conferido; clicando em Vincular pedido(s).`,
      botao,
    );
    return true;
  }

  // CRF 0.5.43: seleção manual real não é ausência de pedido nem prova comercial.
  // Preserva a escolha do usuário e entrega a validação ao fluxo nativo.
  function validarMarcacaoManualCRF(analise, selecionados, radios) {
    if (analise.dataset.bsaProtocoloPedidos !== '2' || analise.dataset.finalizado !== '1') return 'Resultado manual não finalizado pelo protocolo CRF.';
    if (!selecionados.length) return 'Nenhum pedido está efetivamente marcado.';
    const valores = selecionados.map(c => String(c.value || ''));
    if (analise.dataset.quantidadeSelecionados !== String(selecionados.length) ||
        analise.dataset.pedidosSelecionados !== valores.join(',')) return 'A marcação atual difere da seleção manual registrada pela extensão.';
    const lojas = new Set();
    const chaves = new Set();
    for (const c of selecionados) {
      if (!c.checked || c.type !== 'checkbox' || c.disabled || !elementoVisivel(c) || c.dataset.bsaIgnorado === '1') return 'Há pedido marcado indisponível ou ignorado.';
      const partes = String(c.value).split('|');
      if (partes.length < 4 || !partes.slice(0,4).every(x => /^\d+$/.test(x) && Number(x)>0)) return 'Identidade do pedido, entrega, loja ou tipo não confirmada.';
      const chave = partes.slice(0,4).join('|');
      if (chaves.has(chave)) return 'Pedido/entrega duplicado na seleção.';
      chaves.add(chave); lojas.add(partes[2]);
    }
    if (lojas.size !== 1) return 'Pedidos marcados para lojas diferentes.';
    if (radios.length) {
      const marcados = radios.filter(r => r.checked);
      if (marcados.length !== 1 || marcados[0].disabled || !lojas.has(String(marcados[0].value))) return 'Confirme o local de entrega selecionado.';
    }
    return '';
  }

  function tratarSelecaoPedidos() {
    if (!conferirRetornoASelecaoAposCorrecao()) return;
    const estadoSelecao = lerEstado();
    const notaSelecao = notaAtual(estadoSelecao);
    if (!notaSelecao) return;
    if (!passouPelaSelecaoPedidos(notaSelecao, estadoSelecao)) {
      salvarEstado({ ...estadoSelecao, nfKeySelecaoPedidosVisitada: somenteNumeros(notaSelecao.nfKey) });
      registrar('Seleção de pedidos visitada nesta NF; vínculos posteriores não serão desfeitos.', 'info');
    }
    const erro = mensagemErroVisivel();
    if (erro) {
      pausarFalhaTecnicaPedidos(`A Bluesoft exibiu erro na seleção: ${erro}`);
      return;
    }
    const analise = document.querySelector('#bsa-status-analise-pedidos');
    if (!analise) {
      if (ficouEstavel('aguardando_analise_pedidos', 'sem_resultado', TEMPO_MAXIMO_INICIAR_ANALISE_PEDIDOS)) {
        pausarFalhaTecnicaPedidos('A extensão de pedidos não iniciou a análise em 12 segundos.');
      }
      return;
    }

    if(analise.dataset.crfProtocolo!=='2'){pausarAutomacao('Extensão de pedidos com protocolo incompatível. Seleção não autorizada.', 'extensao_pedidos_incompativel');return;}
    const tipo = normalizarComparacao(analise.dataset.tipo || '');
    const mensagem = normalizarTexto(analise.textContent);
    const nfEsperada = somenteNumeros(notaSelecao.nfKey);
    const nfMarcador = somenteNumeros(analise.dataset.nfKey);
    const nfTela = nfKeyDaPagina();
    const nfForm = somenteNumeros(document.querySelector('#formPedidos input[name="nfKey"], #formPedidos input[name="notaFiscalKey"]')?.value);
    if ((nfForm && nfForm !== nfEsperada) || nfMarcador !== nfEsperada || nfTela !== nfEsperada) {
      if (ficouEstavel('identidade_analise_pedidos', `${nfEsperada}|${nfMarcador}|${nfTela}`, 1500)) {
        pausarFalhaTecnicaPedidos(`Contexto inconsistente: fila ${nfEsperada}, tela ${nfTela || '?'}, análise ${nfMarcador || '?'}.`);
      }
      return;
    }
    const checkboxes = Array.from(document.querySelectorAll('#formPedidos input[name="pedidoKeys"]'));
    const selecionados = checkboxes.filter((campo) => campo.checked);
    const botao = document.querySelector('#btnVincular');
    const possuiMarcadorFinal = analise.hasAttribute('data-finalizado');
    const finalizado = possuiMarcadorFinal
      ? analise.dataset.finalizado === '1'
      : ['ok', 'erro', 'erro_tecnico', 'sem_pedido', 'manual'].includes(tipo);

    if (!finalizado) {
      if (!analise.dataset.rlnPrimeiroVistoEm) {
        analise.dataset.rlnPrimeiroVistoEm = String(Date.now());
      }
      const inicio = Number(analise.dataset.iniciadoEm || analise.dataset.rlnPrimeiroVistoEm || 0);
      const protocoloV2 = analise.dataset.bsaProtocoloPedidos === '2';
      const agora = Date.now();
      const ultimoProgresso = Math.max(inicio || 0, Number(analise.dataset.ultimoProgressoEm || 0));
      const excedeu = protocoloV2
        ? (inicio && agora - inicio >= TEMPO_MAXIMO_ANALISE_PEDIDOS_V2) ||
          (ultimoProgresso && agora - ultimoProgresso >= TEMPO_MAXIMO_SEM_PROGRESSO_PEDIDOS_V2)
        : inicio && agora - inicio >= TEMPO_MAXIMO_ANALISE_PEDIDOS;
      if (excedeu) {
        pausarFalhaTecnicaPedidos(`A análise de pedidos excedeu ${protocoloV2 ? '90s sem progresso ou 5min no total' : '60s'}: ${mensagem || 'sem progresso informado'}.`);
        return;
      }

      const estado = lerEstado();
      const mensagemEspera = mensagem
        ? `Extensão verificando os pedidos: ${mensagem}`
        : 'Extensão verificando os pedidos. Aguardando o resultado final.';
      if (estado.etapa !== 'analisando_pedidos_extensao' || estado.mensagem !== mensagemEspera) {
        salvarEstado({
          ...estado,
          etapa: 'analisando_pedidos_extensao',
          mensagem: mensagemEspera,
          acaoAtual: '',
          acaoSolicitadaEm: 0,
        });
      }
      return;
    }

    const quantidadeConfirmada = Number(analise.dataset.quantidadeSelecionados || selecionados.length);
    const valoresConfirmados = normalizarTexto(analise.dataset.pedidosSelecionados || '');
    const valoresSelecionados = selecionados.map((campo) => campo.value).join(',');
    const assinatura = [
      tipo,
      analise.dataset.finalizado || 'legado',
      mensagem,
      quantidadeConfirmada,
      valoresConfirmados,
      valoresSelecionados,
      analise.dataset.bsaProvaSemPedido || '',
      analise.dataset.bsaPesquisaIncompleta || '',
      botao?.disabled,
    ].join('|');
    if (!ficouEstavel('resultado_final_analise_pedidos', assinatura, 1000)) return;

    if (tipo === 'manual') {
      // O resultado "manual" pode significar APENAS que havia um pedido
      // disponível. Nesse caso, o marcador informa 1 selecionado, mas o
      // checkbox real pode continuar desmarcado. Verificar, marcar e vincular.
      // CRF 0.5.35: única opção elegível, identificada pela extensão 1.0.18.
      // Tenta o vínculo nativo; não registra cobertura comercial presumida.
      if (checkboxes.length === 1 && analise.dataset.crfPedidoUnico === String(checkboxes[0].value) &&
          analise.dataset.crfPedidoUnico && !checkboxes[0].disabled && elementoVisivel(checkboxes[0]) &&
          checkboxes[0].dataset.bsaIgnorado !== '1') {
        if (vincularPedidoUnicoComMarcadorManual(analise, checkboxes, botao)) return;
      }

      // Uma escolha manual efetivamente marcada é válida para TENTAR o
      // vínculo nativo; não presumimos compatibilidade comercial.
      const chaveManual = `${notaSelecao.nfKey}:pedidos:vincular`;
      if (lerEstado().acaoAtual === chaveManual) {
        solicitarAcao(chaveManual, 'selecao_pedidos', 'Vínculo manual solicitado; aguardando confirmação nativa.', botao);
        return;
      }
      const radiosManuais = Array.from(document.querySelectorAll('#formPedidos input[type="radio"][name="localEntregaKey"]'));
      const erroManual = validarMarcacaoManualCRF(analise, selecionados, radiosManuais);
      if (erroManual) {
        pausarAutomacao(`${erroManual} Confira os pedidos e, se necessário, clique em Vincular pedido(s) no ERP; depois use Retomar.`, 'selecao_manual_pedidos');
        return;
      }
      if (!botaoPronto(botao)) return;
      const assinaturaManual = [nfEsperada, valoresSelecionados, ...radiosManuais.map(r=>`${r.value}:${r.checked}:${r.disabled}`)].join('|');
      if (!ficouEstavel('selecao_manual_pronta', assinaturaManual, 850)) return;
      // Nunca reaproveitar prova automática anterior como prova desta seleção.
      if (crfExecAtual()?.selecao) crfAtualizar(r=>({...r,selecao:null}));
      solicitarAcao(chaveManual, 'selecao_pedidos',
        `Seleção manual conferida (${selecionados.length} pedido(s)): ${selecionados.map(c=>c.value.split('|')[0]).join(', ')}. Vinculando para validação nativa.`, botao);
      return;
    }

    if (tipo === 'sem_pedido') {
      let prova = null;
      try { prova = JSON.parse(analise.dataset.bsaProvaSemPedido || 'null'); } catch {}
      const negativaComprovada = analise.dataset.bsaProtocoloPedidos === '2' &&
        prova?.nfKey === nfEsperada && prova.completa === true &&
        Number.isSafeInteger(prova.total) && prova.total > 0 && prova.total <= checkboxes.length &&
        prova.concluidos === prova.total && prova.falhas === 0 && prova.incertos === 0 &&
        prova.cancelados === 0 && prova.naoIniciados === 0 && prova.correspondencias === 0 &&
        quantidadeConfirmada === 0 && !selecionados.length && !carregamentoVisivel();
      if (!negativaComprovada) {
        pausarFalhaTecnicaPedidos('Resultado sem pedido sem prova integral ou com tela inconsistente.');
        return;
      }
      if(prova.tipoNF==='2'&&prova.tipoIncompativel===true){
        const dados=lerCadastroPreDoCompradores(nfEsperada,notaSelecao.comprador);
        crfAcumular('sem_pedido_bonificacao','NF sem pedido de bonificação',dados?.codigos?.map(produtoKey=>({produtoKey}))||[]);
        abortarAutomaticamente('NF sem pedido de bonificação');return;
      }
      const dados=lerCadastroPreDoCompradores(nfEsperada,notaSelecao.comprador);
      if(dados&&Array.isArray(prova.diagnosticos)&&prova.diagnosticos.length===prova.total){
        for(const k of new Set(dados.codigos)){
          const encontrados=prova.diagnosticos.flatMap(d=>(d.produtosNf||[]).filter(i=>i.produtoKey===k));
          const saldos=encontrados.flatMap(i=>i.saldosExatos||[]);
          const tipo=saldos.some(x=>x.pedido>0)&&saldos.every(x=>x.saldo<=0)?'sem_saldo':'sem_pedido';
          crfAcumular(tipo,TIPOS_DIVERGENCIA[tipo],[{produtoKey:k}]);
        }
        abortarAutomaticamente(crfMotivo(crfExecAtual()));return;
      }
      registrarDivergenciaNota('sem_pedido');
      abortarAutomaticamente(`Sem pedido compatível: ${prova.concluidos}/${prova.total} pedidos elegíveis consultados sem falhas e sem correspondência com saldo positivo.`);
      return;
    }

    if (tipo !== 'ok' || !selecionados.length) {
      // O marcador v21 não distingue falha de busca HTTP de ausência de saldo.
      // Mesmo a mensagem negativa da extensão não é prova de pesquisa completa.
      pausarFalhaTecnicaPedidos(`Resultado da extensão não comprova a seleção: ${mensagem || 'sem resultado informado'}.`);
      return;
    }

    if (quantidadeConfirmada !== selecionados.length
      || (valoresConfirmados && valoresConfirmados !== valoresSelecionados)) {
      pausarFalhaTecnicaPedidos('A extensão informou que terminou, mas a marcação visível dos pedidos ainda não corresponde ao resultado final.');
      return;
    }

    const nota = notaAtual();
    if (!nota || !botaoPronto(botao)) return;
    let selecao;try{selecao=JSON.parse(analise.dataset.crfSelecao||'null');}catch(_){}
    if(selecao?.nfKey===nfEsperada&&Array.isArray(selecao.provas)&&Array.isArray(selecao.pedidos)&&selecao.pedidos.join(',')===valoresSelecionados&&Number(selecao.em)>=crfExecAtual()?.inicio)crfAtualizar(r=>({...r,selecao}));
    if (analise.dataset.bsaPesquisaIncompleta === '1') {
      const estado = lerEstado();
      const chave = `${nota.nfKey}:pesquisa_pedidos_incompleta`;
      if (!estado.tentativas[chave]) {
        salvarEstado({ ...estado, tentativas: { ...estado.tentativas, [chave]: 1 } });
        registrar('Pesquisa incompleta, mas cobertura positiva comprovada. Vinculando sem garantia da melhor ordem.', 'aviso');
      }
    }
    solicitarAcao(
      `${nota.nfKey}:pedidos:vincular`,
      'selecao_pedidos',
      `${mensagem} Clicando em Vincular pedido(s).`,
      botao,
    );
  }

  // CRF 0.5.37: retorno nativo vazio também pode ser resultado de busca.
  // A ausência inicial de vínculo não prova ausência de pedidos. Uma página
  // inalterada após um clique tampouco prova que a busca foi executada.
  let crfFormOrigemBuscaOutros = null;
  // CRF 0.5.46: toast transitório da busca nativa. Nunca usar texto solto
  // da página nem reaproveitar aviso visível antes do clique.
  const CRF_AVISOS_BUSCA_OUTROS = '.toast-message, .toast, .toast-body, #toast-container > div, .noty_body, .noty_text, .noty_bar, .ui-pnotify-text, .ui-pnotify, .gritter-item, .jGrowl-notification, .notification, .notification-message, .notificacao, [data-notify="message"], [role="alert"], [role="status"], .alert, .errorBox li, .ui-state-error';
  let crfCapturaBuscaOutros = null;
  function crfAvisoNegativoBuscaOutros(texto) {
    const t = normalizarComparacao(texto).replace(/^(?:atencao|aviso|informacao|erro)\s*[:!.-]?\s+/, '').replace(/^[×✕✖]\s*|\s*[×✕✖]$/g, '').trim();
    return /^(?:nenhum pedido (?:foi encontrado|encontrado|disponivel)|nenhum pedido|nao (?:ha|existem?|tem) pedidos?(?: disponiveis?)?|nao (?:foi encontrado nenhum pedido|foram encontrados pedidos|foram encontrados nenhum pedido|foram encontrados pedidos disponiveis))(?: para (?:esta|a) (?:nota fiscal|nf))?[.!]?$/.test(t);
  }
  function crfAvisosVisiveisBuscaOutros() {
    const mapa = new Map();
    for (const el of document.querySelectorAll(CRF_AVISOS_BUSCA_OUTROS)) {
      if (painel && painel.contains(el)) continue;
      if (!elementoVisivel(el)) continue;
      const t = normalizarTexto(el.textContent);
      if (crfAvisoNegativoBuscaOutros(t)) mapa.set(el,t);
    }
    return mapa;
  }
  function crfEncerrarCapturaBuscaOutros(c = crfCapturaBuscaOutros) {
    if (!c) return;
    c.observador?.disconnect();
    if (crfCapturaBuscaOutros === c) crfCapturaBuscaOutros = null;
  }
  function crfContextoCapturaBuscaOutros(c, estado) {
    return !!c && estado.executando && !estado.pausado &&
      somenteNumeros(notaAtual(estado)?.nfKey) === c.origem.nf &&
      crfExecAtual(estado)?.id === c.origem.execucao &&
      estado.acaoAtual === `${c.origem.nf}:pedidos:buscar_outros` &&
      estado.acaoDocumentoId === c.origem.documento &&
      Number(estado.acaoSolicitadaEm || 0) >= c.origem.em &&
      Date.now() - Number(estado.acaoSolicitadaEm || 0) <= TEMPO_MAXIMO_CORRECAO_PEDIDOS;
  }
  function crfCapturarAvisoBuscaOutros(c = crfCapturaBuscaOutros) {
    if (!c || c.aviso) return;
    const estado = lerEstado();
    if (!crfContextoCapturaBuscaOutros(c,estado)) { crfEncerrarCapturaBuscaOutros(c); return; }
    const form = document.querySelector('#formExibePedidos');
    if (!form || nfKeyDaPagina() !== c.origem.nf ||
      somenteNumeros(form.querySelector('input[name="nfKey"], input[name="notaFiscalKey"]')?.value) !== c.origem.nf ||
      form.querySelector('input[name="conversationId"]')?.value !== c.origem.cid) return;
    const novos = crfAvisosVisiveisBuscaOutros();
    for (const [el,t] of novos) {
      if (c.anteriores.get(el) !== t) { c.aviso = {texto:t,em:Date.now()}; break; }
    }
    c.anteriores = novos;
    if (c.aviso) c.observador?.disconnect(); // guardar prova mesmo depois que o toast desaparecer
  }
  function crfIniciarCapturaBuscaOutros(origem) {
    crfEncerrarCapturaBuscaOutros();
    const c = {origem,anteriores:crfAvisosVisiveisBuscaOutros(),aviso:null,observador:null};
    crfCapturaBuscaOutros = c;
    c.observador = new MutationObserver(() => crfCapturarAvisoBuscaOutros(c));
    c.observador.observe(document.documentElement,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden','aria-hidden','role']});
    window.setTimeout(() => crfEncerrarCapturaBuscaOutros(c),TEMPO_MAXIMO_CORRECAO_PEDIDOS+5000);
    return c;
  }
  function crfAvisoConfirmadoBuscaOutros(origem, estado) {
    const c = crfCapturaBuscaOutros;
    if (!c || !origem || c.origem.em !== origem.em || c.origem.cid !== origem.cid ||
      c.origem.nf !== origem.nf || c.origem.execucao !== origem.execucao ||
      c.origem.documento !== origem.documento || !crfContextoCapturaBuscaOutros(c,estado)) return '';
    crfCapturarAvisoBuscaOutros(c);
    return c.aviso?.texto || '';
  }
  function crfBuscaOutrosExpirou(estado, agora = Date.now()) {
    return /:pedidos:buscar_outros$/.test(estado.acaoAtual || '') &&
      Number(estado.acaoSolicitadaEm || 0) > 0 && agora - Number(estado.acaoSolicitadaEm) >= TEMPO_MAXIMO_CORRECAO_PEDIDOS;
  }

  function crfRetornoVazioBuscaOutros(origem, atual) {
    if (!origem || origem.nf !== atual.nf || !origem.cid || origem.cid !== atual.cid ||
        !origem.execucao || origem.execucao !== atual.execucao || !atual.estruturaVazia ||
        !atual.acaoConfirmada || !Number.isFinite(origem.em) || origem.em <= 0) return false;
    // Navegação nativa posterior à ação, nunca recarga manual, back/forward
    // ou simples reinjeção do userscript no mesmo documento.
    if (atual.documento !== origem.documento) {
      return atual.tipoNavegacao === 'navigate' && Number.isFinite(atual.origemTempo) &&
        atual.origemTempo >= origem.em && atual.origemTempo > origem.origemTempo &&
        (atual.http === 0 || (atual.http >= 200 && atual.http < 300));
    }
    // Suporte à eventual atualização AJAX: exigir substituição do formulário
    // original pelo ERP, não mera espera com a mesma página.
    return atual.formularioSubstituido === true;
  }

  function tratarPedidosSemPedido() {
    if (tratarDesvinculacaoCorretivaDePedidos()) return;
    const estado = lerEstado();
    const form = document.querySelector('#formExibePedidos');
    if (!form || document.readyState !== 'complete' || carregamentoVisivel()) return;
    const nf = somenteNumeros(notaAtual(estado)?.nfKey);
    const nfForm = somenteNumeros(form.querySelector('input[name="nfKey"], input[name="notaFiscalKey"]')?.value);
    const cid = form.querySelector('input[name="conversationId"]')?.value || '';
    const execucao = crfExecAtual(estado)?.id || '';
    if (!nf || nfForm !== nf || nfKeyDaPagina() !== nf || !cid || !execucao) {
      pausarFalhaTecnicaPedidos('Identidade não comprovada na tela de pedidos vazia.');
      return;
    }
    if (document.querySelector('#dadosPedidos tbody tr, #formPedidos, input[name="pedidoKeys"], #btnVincular, #btnProsseguirParaEditarItens, #formExibeItensNaoPedidos, [onclick*="desvincularPedido"]')) return;
    const botao = Array.from(document.querySelectorAll('button')).find(b => String(b.getAttribute('onclick') || '').includes('vincularOutrosPedidos'));
    const titulo = normalizarComparacao(document.querySelector('.page-subtitle')?.textContent);
    const erro = normalizarComparacao(mensagemErroVisivel());
    const negativa = /^nenhum pedido foi encontrado[.!]?$/.test(erro);
    const fatal = erroFatalDaPagina();
    const estruturaVazia = titulo === 'pedidos vinculados' && !!botao && elementoVisivel(botao) &&
      !!document.querySelector('#btnCriarPedidoBaseadoNf') && !form.querySelector('#pedidoAtualKey')?.value;
    const chave = `${nf}:buscar_pedidos_sem_vinculo`;
    const acao = `${nf}:pedidos:buscar_outros`;
    const tentativas = estado.tentativas || {};
    const origem = tentativas[`${chave}:origem`];
    const nav = performance.getEntriesByType('navigation')[0];
    const atual = {nf,cid,execucao,documento:ABA_ID,origemTempo:performance.timeOrigin,
      tipoNavegacao:nav?.type || '',http:Number(nav?.responseStatus || 0),estruturaVazia,
      acaoConfirmada:estado.acaoAtual === acao && estado.acaoDocumentoId === origem?.documento &&
        Number(estado.acaoSolicitadaEm || 0) >= Number(origem?.em || 0),
      formularioSubstituido:!!crfFormOrigemBuscaOutros && crfFormOrigemBuscaOutros !== form && !crfFormOrigemBuscaOutros.isConnected};
    const retornoVazio = crfRetornoVazioBuscaOutros(origem, atual);
    const estruturaAviso = titulo === 'pedidos vinculados' && !!botao && elementoVisivel(botao) && !form.querySelector('#pedidoAtualKey')?.value;
    const avisoCapturado = estruturaAviso && atual.acaoConfirmada ? crfAvisoConfirmadoBuscaOutros(origem,estado) : '';
    if (!ficouEstavel(`pedidos_sem_vinculo:${nf}`, `${nf}|${cid}|${titulo}|${erro}|${fatal}|${!!botao}|${botao?.disabled}|${estado.acaoAtual}|${retornoVazio}|${avisoCapturado}`, 1800)) return;
    if (fatal || (erro && !negativa && !crfAvisoNegativoBuscaOutros(erro))) { pausarFalhaTecnicaPedidos(`Erro ao consultar pedidos: ${fatal || erro}`); return; }
    if (negativa || avisoCapturado || retornoVazio) {
      crfEncerrarCapturaBuscaOutros();
      registrar(avisoCapturado ? `Busca nativa confirmou ausência de pedidos: ${avisoCapturado}` : negativa ? 'Bluesoft informou que nenhum pedido foi encontrado.' :
        'Busca nativa concluída: a Bluesoft retornou Pedidos vinculados sem grade, vínculo ou opção de Prosseguir.', 'info');
      registrarDivergenciaNota('sem_pedido');
      const motivo = 'Sem pedido: Nenhum pedido foi encontrado pela Bluesoft após buscar pedidos disponíveis.';
      // Manter o registro das divergências anteriores se a nota for abortada.
      // Em pausa manual, a pendência pode ser resolvida pelo operador.
      if (lerAjustes().autoAbortar && crfExecAtual()?.bloqueios.length) crfAcumular('sem_pedido', motivo);
      abortarAutomaticamente(motivo);
      return;
    }
    if (tentativas[chave]) {
      if (estado.acaoAtual === acao && Date.now() - Number(estado.acaoSolicitadaEm || 0) < TEMPO_MAXIMO_CORRECAO_PEDIDOS) return;
      pausarAutomacao(`Busca inconclusiva: não houve retorno nativo vazio confirmado (nova página: ${origem ? atual.documento !== origem.documento : 'sem origem'}; navegação: ${atual.tipoNavegacao || '?'}; formulário substituído: ${atual.formularioSubstituido}). Nenhum pedido foi descartado.`, 'pedido_busca_inconclusiva');
      return;
    }
    if (!botaoPronto(botao)) {
      pausarAutomacao('Não há botão de busca de pedidos disponível nesta tela vazia. Não é prova de ausência de pedido.', 'pedido_busca_inconclusiva');
      return;
    }
    const origemNova = {nf,cid,execucao,documento:ABA_ID,origemTempo:performance.timeOrigin,em:Date.now()};
    crfFormOrigemBuscaOutros = form;
    salvarEstado({...estado, tentativas:{...tentativas,[chave]:1,[`${chave}:origem`]:origemNova}});
    const captura = crfIniciarCapturaBuscaOutros(origemNova);
    if (solicitarAcao(acao,'selecao_pedidos','Nenhum vínculo atual; consultando pedidos pelo botão Vincular outros pedidos (uma tentativa).',botao)) {
      crfCapturarAvisoBuscaOutros(captura);
    } else crfEncerrarCapturaBuscaOutros(captura);
  }

  // CORRECAO_UNICA_PEDIDOS: entrada direta em Pedidos vinculados.
  function iniciarCorrecaoDiretaPedidosVinculados() {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota || passouPelaSelecaoPedidos(nota, estado)) return false;
    const chaveTentativa = chaveTentativaCorrecaoPedidos(nota.nfKey);
    if (recuperacaoPedidosDaNota(nota, estado) || Number(estado.tentativas[chaveTentativa] || 0) >= 1) {
      registrarFalhaCorrecaoPedidos('A correção única já foi utilizada; não repetirei a desvinculação.');
      return true;
    }
    const form = document.querySelector('#formExibePedidos');
    const nfKey = somenteNumeros(nota.nfKey);
    const nfForm = somenteNumeros(form?.querySelector('input[name="nfKey"]')?.value);
    const linhas = Array.from(document.querySelectorAll('#dadosPedidos tbody tr'))
      .filter((linha) => linha.querySelector('td'));
    const botoes = botoesDesvincularPedido();
    const ids = botoes.map((item) => item.id);
    if (carregamentoVisivel() || !linhas.length) return true;
    const assinatura = `${nfKey}|${nfForm}|${linhas.length}|${ids.join(',')}`;
    if (!ficouEstavel('correcao_direta_pedidos', assinatura, 1200)) return true;
    if (!nfKey || nfForm !== nfKey || nfKeyDaPagina() !== nfKey
      || botoes.length !== linhas.length || ids.some((id) => !id)
      || new Set(ids).size !== ids.length
      || linhas.some((linha) => botoes.filter((item) => linha.contains(item.elemento)).length !== 1)) {
      pausarAutomacao('Não foi possível comprovar a NF e todos os X dos pedidos pré-vinculados. Nenhum pedido foi removido.',
        'correcao_direta_pedidos_insegura');
      return true;
    }
    if (!botoes.every((item) => botaoPronto(item.elemento))) return true;
    salvarEstado({
      ...estado,
      tentativas: { ...estado.tentativas, [chaveTentativa]: 1 },
      recuperacaoPedidos: {
        nfKey, fase: 'desvinculando', pedidosOriginais: ids,
        pedidosRemocaoSolicitada: [], pedidoPendente: '', iniciadaEm: Date.now(),
      },
    });
    registrar(`Pedido(s) ${ids.join(',')} já vinculado(s) antes da seleção; iniciando correção única pelo X.`, 'info');
    return tratarDesvinculacaoCorretivaDePedidos();
  }

  function tratarPedidosVinculados() {
    if (tratarDesvinculacaoCorretivaDePedidos()) return;
    if (iniciarCorrecaoDiretaPedidosVinculados()) return;
    const erro = mensagemErroVisivel();
    const problemaVinculo = textoDeProblemaDeVinculo();
    if (problemaVinculo) {
      registrarDivergenciaNota('sem_pedido');
      abortarAutomaticamente(`Ainda existem itens sem vínculo com pedido: ${problemaVinculo}`);
      return;
    }
    if (erro) {
      falharEFechar('pedidos_vinculados_prosseguir', erro);
      return;
    }

    const linhas = Array.from(document.querySelectorAll('#dadosPedidos tbody tr'));
    const botao = document.querySelector('#btnProsseguirParaEditarItens');
    const assinatura = `${linhas.length}|${normalizarTexto(document.querySelector('.page-subtitle')?.textContent)}|${botao?.disabled}`;
    if (!linhas.length || !ficouEstavel('pedidos_vinculados', assinatura, 1200)) return;

    const nota = notaAtual();
    solicitarAcao(
      `${nota.nfKey}:pedidos_vinculados:prosseguir`,
      'pedidos_vinculados_prosseguir',
      'Pedido(s) vinculado(s) e nenhum item sem vínculo detectado; clicando em Prosseguir.',
      botao,
    );
  }

  function tratarItensImpostos() {
    const problemaVinculo = textoDeProblemaDeVinculo();
    if (problemaVinculo) {
      registrarDivergenciaNota('sem_pedido');
      abortarAutomaticamente(`Foi encontrado item sem pedido na conferência: ${problemaVinculo}`);
      return;
    }
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('itens_impostos_prosseguir', erro);
      return;
    }

    const seletorItens = document.querySelector('#notaFiscalItemKeyProximo');
    const botao = document.querySelector('#btnProsseguirDoItemPedido');
    const assinatura = `${seletorItens?.options?.length || 0}|${seletorItens?.value || ''}|${botao?.disabled}`;
    if (!seletorItens?.options?.length || !ficouEstavel('itens_impostos', assinatura, 1200)) return;

    const nota = notaAtual();
    solicitarAcao(
      `${nota.nfKey}:itens_impostos:prosseguir`,
      'itens_impostos_prosseguir',
      `Tela de impostos reconhecida com ${seletorItens.options.length} item(ns); clicando em Prosseguir.`,
      botao,
    );
  }

  function botaoProsseguirItensBloqueados() {
    return Array.from(document.querySelectorAll('button'))
      .find((botao) => String(botao.getAttribute('onclick') || '').includes('prosseguirParaTotalizacao'))
      || null;
  }

  function resumoItensBloqueados() {
    const linhas = Array.from(document.querySelectorAll('#tabelaItensBloquedos tbody tr'));
    const exemplos = linhas.slice(0, 2).map((linha) => {
      const celulas = Array.from(linha.cells || []);
      const descricao = normalizarTexto(celulas[1]?.textContent || '');
      const percentual = normalizarTexto(celulas[5]?.textContent || '');
      const limite = normalizarTexto(celulas[6]?.textContent || '');
      return `${descricao}${percentual ? ` (${percentual}; limite ${limite || '?'})` : ''}`;
    }).filter(Boolean);
    return {
      quantidade: linhas.length,
      exemplos,
    };
  }

  let crfCustoEmCurso=null;
  function crfLerBloqueiosCusto() {
    const tabela=document.querySelector('#formItensBloqueados #tabelaItensBloquedos');
    const h=[...tabela?.querySelectorAll('thead th')||[]].map(e=>normalizarComparacao(e.textContent));
    if(JSON.stringify(h)!==JSON.stringify(['codigo','descricao','custo unitario','preco atual','diferenca','percentual de diferenca','percentual maximo permitido']))return [];
    const linhas=[...tabela.querySelectorAll('tbody tr')];
    if(!linhas.length||linhas.some(l=>l.cells.length!==7))return [];
    return linhas.map(l=>({produtoKey:normalizarTexto(l.cells[0].textContent),descricao:normalizarTexto(l.cells[1].textContent),custo:normalizarTexto(l.cells[2].textContent),preco:normalizarTexto(l.cells[3].textContent),diferenca:normalizarTexto(l.cells[4].textContent),percentual:normalizarTexto(l.cells[5].textContent),limite:normalizarTexto(l.cells[6].textContent)}));
  }
  function crfAssinaturaCusto(itens) {return JSON.stringify(itens.map(({atribuicaoCusto,...i})=>i));}
  function crfCatalogoCusto() {
    const c=JSON.parse(localStorage.getItem('crf:compradores:setores:v1')||'null');
    if(c?.v!==1||!Number.isFinite(c.coletadoEm)||Date.now()<c.coletadoEm||Date.now()-c.coletadoEm>=3600000||!Array.isArray(c.linhas))throw new Error('Catálogo de setores indisponível ou vencido');
    return c;
  }
  function crfCandidatoCusto(i,linhas) {
    // Nome exato apenas delimita a consulta; não autoriza atribuição sozinho.
    const candidatos=linhas.filter(x=>normalizarComparacao(x.descricao)===normalizarComparacao(i.descricao));
    if(candidatos.length!==1||!codigoCadastroPreValido(candidatos[0].produtoNf))throw new Error('Produto/linha faturada não identificada de forma única');
    const x=candidatos[0];
    if(linhas.filter(y=>y.produtoNf===x.produtoNf).length!==1)throw new Error('Mais de uma linha faturada do mesmo produto');
    return x;
  }
  function crfCadastroCusto(doc,codigo) {
    const principais=[...doc.querySelectorAll('input[id="produtoKey"]')];
    const principal=principais.length===1?String(principais[0].value).trim():'';
    if(!codigoCadastroPreValido(principal)||!codigoCadastroPreValido(codigo))throw new Error('Identidade do produto principal não confirmada');
    const caixas=[];
    if(principal!==codigo){
      const id='produtoCaixa_produtoCaixaKey_'+codigo;
      // Valida apenas a caixa faturada; linhas de outras caixas e modelos vazios não são prova contra ela.
      const alvo=[...doc.querySelectorAll('#tableCompraCaixa input[name="produtoCaixa.produtoCaixaKey"]')].filter(e=>e.id===id||String(e.value).trim()===codigo);
      if(alvo.length!==1||alvo[0].id!==id||String(alvo[0].value).trim()!==codigo||!alvo[0].closest('tr'))throw new Error('Identidade da caixa faturada não confirmada: '+codigo);
      caixas.push(codigo);
    }
    const selects=doc.querySelectorAll('#compras_setorCompra');
    const opcoes=selects.length===1?[...selects[0].querySelectorAll('option[selected]')]:[];
    const setorKey=opcoes.length===1?String(opcoes[0].value).trim():'';
    if(!codigoCadastroPreValido(setorKey))throw new Error('Setor do produto não confirmado');
    return {principal,caixas,setorKey,codigo};
  }
  function crfAtribuirCusto(i,linhas,cadastro,catalogo,nota) {
    if(String(i.produtoKey)!==cadastro.principal&&String(i.produtoKey)!==cadastro.codigo)throw new Error('Código bloqueado não corresponde ao principal ou à caixa faturada');
    const ids=new Set(cadastro.codigo!==cadastro.principal?[cadastro.codigo]:[cadastro.principal,...cadastro.caixas]);
    const rel=linhas.filter(x=>ids.has(x.produtoNf));
    // Descrição exata da tela nativa: nunca associar por aproximação de nome.
    const candidatos=rel.filter(x=>normalizarComparacao(x.descricao)===normalizarComparacao(i.descricao));
    if(candidatos.length!==1)throw new Error('Produto/linha faturada não identificada de forma única');
    const x=candidatos[0];
    if(linhas.filter(y=>y.produtoNf===x.produtoNf).length!==1)throw new Error('Mais de uma linha faturada do mesmo produto');
    const setores=catalogo.linhas.filter(s=>String(s.setorKey)===cadastro.setorKey);
    if(setores.length!==1||setores[0].ativo!==true||!normalizarTexto(setores[0].comprador))throw new Error('Comprador do setor não confirmado');
    const comprador=normalizarTexto(setores[0].comprador);
    if(!nomesEmComprador(nota.comprador).some(n=>normalizarComparacao(n)===normalizarComparacao(comprador)))throw new Error('Comprador atual não consta na NF da fila');
    return {ok:true,nfKey:String(nota.nfKey),total:linhas.length,indice:x.indice,produtoNf:x.produtoNf,produtoPrincipal:cadastro.principal,setorKey:cadastro.setorKey,comprador};
  }
  async function crfConsultarBloqueiosCusto(nota,itens,totalEsperado) {
    const falha=(i,erro)=>({...i,atribuicaoCusto:{ok:false,motivo:String(erro?.message||erro)}});
    const ctrl=new AbortController(), timer=setTimeout(()=>ctrl.abort(),12000);
    const get=async(url,accept)=>{
      const res=await fetch(url,{method:'GET',credentials:'same-origin',cache:'no-store',signal:ctrl.signal,headers:{Accept:accept}});
      if(!res.ok)throw new Error('HTTP '+res.status);return res;
    };
    try {
      const nfKey=String(nota.nfKey), catalogo=crfCatalogoCusto();
      const j=await (await get(`/flex//erp-app/areas/operacao/recebimento/confronto-nfe-x-pedido/${encodeURIComponent(nfKey)}.action`,'application/json')).json();
      const v=interpretarConfrontoCadastroPre(j,nfKey);
      if(totalEsperado!=null&&v.total!==totalEsperado)throw new Error('Total faturado mudou desde a abertura da NF');
      const linhas=j.itens.map((x,k)=>({indice:k+1,produtoNf:codigoCadastroPreValido(x.produtoKey)?String(x.produtoKey):null,descricao:normalizarTexto(x.produto||x.produtoDescricao||'')}));
      const cache=new Map(), saida=[];
      // Uma consulta por produto faturado candidato, confirmando o vínculo ao código bloqueado.
      for(const i of itens){
        try {
          const candidato=crfCandidatoCusto(i,linhas), codigo=candidato.produtoNf;
          if(!cache.has(codigo))cache.set(codigo,(async()=>crfCadastroCusto(new DOMParser().parseFromString(await (await get(`/flex/comercial/produto/editar.action?produtoKey=${encodeURIComponent(codigo)}`,'text/html,application/xhtml+xml')).text(),'text/html'),codigo))());
          const cadastro=await cache.get(codigo);
          // Reconfirma catálogo antes de publicar a atribuição.
          const atual=crfCatalogoCusto();
          if(atual.coletadoEm!==catalogo.coletadoEm)throw new Error('Catálogo de setores mudou durante a consulta');
          saida.push({...i,atribuicaoCusto:crfAtribuirCusto(i,linhas,cadastro,atual,nota)});
        }catch(e){saida.push(falha(i,e));}
      }
      return saida;
    }catch(e){return itens.map(i=>falha(i,e));}finally{clearTimeout(timer);}
  }
  function tratarItensBloqueadosCustoPreco() {
    const botao=botaoProsseguirItensBloqueados(), form=document.querySelector('#formItensBloqueados');
    const resumo=resumoItensBloqueados();
    if(!botao||!form||!resumo.quantidade||carregamentoVisivel())return;
    const itens=crfLerBloqueiosCusto();
    if(!itens.length||itens.some(i=>!codigoCadastroPreValido(i.produtoKey)||!i.descricao)){pausarAutomacao('CRF: tabela de custo não interpretada; não avançar.', 'falha_tecnica_custo');return;}
    const assinatura=crfAssinaturaCusto(itens), nota=notaAtual(), r=crfExecAtual();
    if(!r||!nota||!ficouEstavel('itens_bloqueados_custo_preco',assinatura+'|'+botao.disabled,1200))return;
    const motivo=`Bloqueio custo/preço (${itens.length} item(ns))`;
    let b=r.bloqueios.find(b=>b.tipo==='custo_preco'&&crfAssinaturaCusto(b.itens||[])===assinatura);
    // O impedimento é registrado ANTES de qualquer consulta. Falha de atribuição nunca libera a NF.
    if(!b){crfAcumular('custo_preco',motivo,itens.map(i=>({...i,atribuicaoCusto:null})));return;}
    if(!b.itens.every(i=>i.atribuicaoCusto&&typeof i.atribuicaoCusto.ok==='boolean')){
      if(crfCustoEmCurso)return;
      const trabalho={id:r.id,form,assinatura};crfCustoEmCurso=trabalho;
      crfConsultarBloqueiosCusto(nota,itens,r.totalFaturados).then(saida=>{
        const e=lerEstado(), atual=crfExecAtual(e);
        if(!e.executando||e.pausado||atual?.id!==trabalho.id||document.querySelector('#formItensBloqueados')!==form||crfAssinaturaCusto(crfLerBloqueiosCusto())!==assinatura||!conferirIdentidadeDaNota())return;
        crfAtualizar(x=>({...x,autorizacao:null,bloqueios:x.bloqueios.map(b=>b.tipo==='custo_preco'&&crfAssinaturaCusto(b.itens||[])===assinatura?{...b,itens:saida}:b)}));
      }).catch(e=>console.warn('[CRF] atribuição custo:',e)).finally(()=>{if(crfCustoEmCurso===trabalho)crfCustoEmCurso=null;});
      return;
    }
    solicitarAcao(`${nota.nfKey}:custo_preco:prosseguir`,'custo_preco_prosseguir','Bloqueio de custo registrado; prosseguindo SOMENTE para análise, liberação impedida.',botao);
  }

  function tratarTotalizacao() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('totalizacao_prosseguir', erro);
      return;
    }

    const tabela = document.querySelector('#tabelaTotalizacao');
    const botao = document.querySelector('#botaoProsseguir');
    if (!tabela || !botao || carregamentoVisivel()) return;
    const diferencas = Array.from(tabela.querySelectorAll('td.diferenca'));
    const linhas = Array.from(tabela.querySelectorAll('tbody tr'));
    const itensNaoPedidos = linhas
      .map((linha) => linha.cells?.[4])
      .filter(Boolean);
    const assinatura = [
      ...diferencas.map((celula) => normalizarTexto(celula.textContent)),
      '|NAO_PEDIDOS|',
      ...itensNaoPedidos.map((celula) => normalizarTexto(celula.textContent)),
      botao.disabled,
    ].join('¦');
    if (!diferencas.length || !itensNaoPedidos.length || !ficouEstavel('totalizacao', assinatura, 1200)) return;

    const valoresDiferenca = diferencas.map((celula) => valorMonetarioBr(celula.textContent));
    const valoresNaoPedidos = itensNaoPedidos.map((celula) => valorMonetarioBr(celula.textContent));
    if ([...valoresDiferenca, ...valoresNaoPedidos].some(Number.isNaN)) {
      pausarAutomacao('Não consegui interpretar todos os valores da totalização.', 'falha_tecnica_totalizacao');
      return;
    }
    const diferencasNaoZero = valoresDiferenca.filter((valor) => Math.abs(valor) > 0.004);
    const naoPedidosNaoZero = valoresNaoPedidos.filter((valor) => Math.abs(valor) > 0.004);
    if (diferencasNaoZero.length) crfAcumular('valor',`Totalização divergente: ${diferencasNaoZero.length} campo(s) não zerado(s)`);
    if (naoPedidosNaoZero.length) crfAcumular('sem_pedido',`Totalização: ${naoPedidosNaoZero.length} campo(s) de itens não pedidos`);
    crfAtualizar(r=>({...r,totalizacaoOk:true}));

    const nota = notaAtual();
    solicitarAcao(
      `${nota.nfKey}:totalizacao:prosseguir`,
      'totalizacao_prosseguir',
      diferencasNaoZero.length||naoPedidosNaoZero.length?'Totalização com impeditivos registrados; avançando para análise.':'Totalização conferida: diferenças e itens não pedidos zerados; clicando em Prosseguir.',
      botao,
    );
  }

  // =====================================================
  // REGRA VENCIMENTO DIVERGENCIA FINANCEIRA
  // XML tem prioridade. ERP só é escolhido quando o XML não estiver disponível
  // como opção e as datas das duas origens forem seguras e compatíveis.
  // =====================================================
  function diaUtcDeDataBr(texto) {
    const achou = normalizarTexto(texto).match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
    if (!achou) return Number.NaN;
    const dia = Number(achou[1]);
    const mes = Number(achou[2]);
    const ano = Number(achou[3]);
    const data = new Date(Date.UTC(ano, mes - 1, dia));
    if (data.getUTCFullYear() !== ano || data.getUTCMonth() !== mes - 1 || data.getUTCDate() !== dia) {
      return Number.NaN;
    }
    return Math.floor(data.getTime() / 86400000);
  }

  function hojeComoDiaUtcLocal() {
    const agora = new Date();
    return Math.floor(Date.UTC(
      agora.getFullYear(),
      agora.getMonth(),
      agora.getDate(),
    ) / 86400000);
  }

  function blocoFinanceiroPorTitulo(tituloEsperado) {
    const alvo = normalizarComparacao(tituloEsperado);
    const titulo = Array.from(document.querySelectorAll('h5'))
      .find((elemento) => normalizarComparacao(elemento.textContent).includes(alvo));
    return titulo?.closest('.col-md-6') || titulo?.parentElement || null;
  }

  function parcelasFinanceirasDoBloco(tituloEsperado) {
    const bloco = blocoFinanceiroPorTitulo(tituloEsperado);
    if (!bloco) return [];

    return Array.from(bloco.querySelectorAll('.ui-grid-row'))
      .map((linha, indice) => {
        const celulas = Array.from(linha.querySelectorAll('[role="gridcell"] .ui-grid-cell-contents'));
        const valores = celulas.map((celula) => normalizarTexto(
          celula.getAttribute('title') || celula.textContent,
        ));
        if (valores.length < 2) return null;
        return {
          parcela: valores[0] || String(indice + 1),
          vencimento: valores[1] || '',
          valor: valores[2] || '',
        };
      })
      .filter(Boolean);
  }

  function analisarVencimentosDivergenciaFinanceira() {
    const erp = parcelasFinanceirasDoBloco('Dados gerados pelo ERP');
    const xml = parcelasFinanceirasDoBloco('Dados gerados pelo XML');
    const hoje = hojeComoDiaUtcLocal();

    if (!erp.length || !xml.length) {
      return {
        seguro: false,
        motivo: 'Não consegui ler as parcelas e vencimentos dos dois quadros (ERP e XML).',
        erp,
        xml,
      };
    }

    if (erp.length !== xml.length) {
      return {
        seguro: false,
        motivo: `Quantidade de parcelas diferente: ERP ${erp.length} x XML ${xml.length}.`,
        erp,
        xml,
      };
    }

    const erpPorParcela = new Map(erp.map((item) => [normalizarComparacao(item.parcela), item]));
    let maxDiferenca = 0;
    let todasIguais = true;

    for (let indice = 0; indice < xml.length; indice += 1) {
      const itemXml = xml[indice];
      const chave = normalizarComparacao(itemXml.parcela);
      const itemErp = erpPorParcela.get(chave) || erp[indice];
      if (!itemErp) {
        return { seguro: false, motivo: `Não encontrei no ERP a parcela ${itemXml.parcela}.`, erp, xml };
      }

      const diaErp = diaUtcDeDataBr(itemErp.vencimento);
      const diaXml = diaUtcDeDataBr(itemXml.vencimento);
      if (Number.isNaN(diaErp) || Number.isNaN(diaXml)) {
        return {
          seguro: false,
          motivo: `Não consegui interpretar o vencimento da parcela ${itemXml.parcela}: ERP ${itemErp.vencimento || '?'} x XML ${itemXml.vencimento || '?'}.`,
          erp,
          xml,
        };
      }

      if (diaErp < hoje || diaXml < hoje) {
        return {
          seguro: false,
          motivo: `Há vencimento já vencido na parcela ${itemXml.parcela}: ERP ${itemErp.vencimento} x XML ${itemXml.vencimento}.`,
          erp,
          xml,
        };
      }

      const diasAteErp = diaErp - hoje;
      const diasAteXml = diaXml - hoje;
      if (diasAteErp <= DIAS_PROXIMO_VENCIMENTO_FINANCEIRO || diasAteXml <= DIAS_PROXIMO_VENCIMENTO_FINANCEIRO) {
        return {
          seguro: false,
          motivo: `Vencimento muito próximo na parcela ${itemXml.parcela}: ERP ${itemErp.vencimento} (${diasAteErp} dia(s)) x XML ${itemXml.vencimento} (${diasAteXml} dia(s)). Exijo mais de ${DIAS_PROXIMO_VENCIMENTO_FINANCEIRO} dias para liberar automaticamente.`,
          erp,
          xml,
        };
      }

      const diferenca = Math.abs(diaXml - diaErp);
      maxDiferenca = Math.max(maxDiferenca, diferenca);
      if (diferenca !== 0) todasIguais = false;
      if (diferenca > MAX_DIFERENCA_VENCIMENTO_FINANCEIRO_DIAS) {
        return {
          seguro: false,
          motivo: `Vencimentos muito diferentes na parcela ${itemXml.parcela}: ERP ${itemErp.vencimento} x XML ${itemXml.vencimento} (${diferenca} dias).`,
          erp,
          xml,
        };
      }
    }

    return {
      seguro: true,
      erp,
      xml,
      todasIguais,
      maxDiferenca,
      resumo: todasIguais
        ? `Vencimentos ERP/XML iguais, não vencidos e com mais de ${DIAS_PROXIMO_VENCIMENTO_FINANCEIRO} dias de folga (${xml.map((item) => item.vencimento).join(', ')}).`
        : `Vencimentos ERP/XML não vencidos, com mais de ${DIAS_PROXIMO_VENCIMENTO_FINANCEIRO} dias de folga e dentro da tolerância de ${MAX_DIFERENCA_VENCIMENTO_FINANCEIRO_DIAS} dias (maior diferença: ${maxDiferenca} dia(s)).`,
    };
  }

  function opcaoStatusFinanceiro(select, codigo, trechoDescricao) {
    return Array.from(select?.options || []).find((opcao) => {
      const valor = normalizarComparacao(opcao.value).replace(/[_-]+/g, ' ');
      const descricao = normalizarComparacao(opcao.textContent);
      return valor.includes(normalizarComparacao(codigo).replace(/[_-]+/g, ' '))
        || descricao.includes(normalizarComparacao(trechoDescricao));
    }) || null;
  }

  function selecionarStatusFinanceiro(select, opcao) {
    if (!select || !opcao) return false;
    if (select.value !== opcao.value) {
      select.value = opcao.value;
      opcao.selected = true;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return select.value === opcao.value;
  }

  // CORREÇÃO v0.3.17:
  // esta rotina usa duas estabilizações independentes:
  // 1) datas_divergencia_financeira
  // 2) status_divergencia_financeira
  // Com o Map acima, uma não reinicia mais o relógio da outra.
  function tratarDivergenciaFinanceira() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('divergencia_financeira_prosseguir', erro);
      return;
    }
    if (carregamentoVisivel()) return;

    const select = document.querySelector('#select-status-divergencia-financeira');
    const botaoSalvar = document.querySelector('#btn-salvar-divergencia-financeira');
    const botaoProsseguir = document.querySelector('#btn-prosseguir-divergencia-financeira');
    if (!select || !botaoProsseguir) return;

    // Use Ctrl+F: SINCRONIZACAO FINANCEIRO V3.3
    // A EXTENSÃO decide a fonte após comparar vencimentos E valores.
    // Não duplicamos a regra antiga de diferença absoluta de 7 dias.
    // Antes de "Pronta=1", a extensão ainda pode estar montando o Angular.
    const raiz = document.documentElement;
    if (raiz.dataset.bsaDivergenciaFinanceiraPronta !== '1') {
      if (ficouEstavel('aguardando-extensao-financeira', 'aguardando-decisao', TEMPO_MAXIMO_EXTENSAO_FINANCEIRA_MS)) {
        pausarAutomacao('A extensão financeira v3.3 não confirmou a análise em 12 segundos. Confira se operacao.js carregou nesta URL (inclusive /flex//). Não avancei nem abortei a nota.', 'extensao_financeira_sem_resposta');
      }
      return;
    }

    const autorizada = raiz.dataset.bsaDivergenciaFinanceiraAutorizada === '1'
      && raiz.dataset.bsaDivergenciaFinanceiraBloqueada === '0';
    const motivoExtensao = normalizarTexto(raiz.dataset.bsaDivergenciaFinanceiraMotivo || '');
    const origemEscolhida = normalizarTexto(raiz.dataset.bsaDivergenciaFinanceiraFonte || '').toUpperCase();
    const versaoExtensao = normalizarTexto(raiz.dataset.bsaDivergenciaFinanceiraVersao || '');
    if (versaoExtensao !== '3.3') {
      pausarAutomacao('Extensão financeira desatualizada ou incompatível. É necessário operacao.js v3.3; não abortei a NF.', 'extensao_financeira_incompativel');
      return;
    }
    if (!autorizada || !['XML', 'ERP'].includes(origemEscolhida)) {
      crfAcumular('financeira',`Divergência financeira não autorizada: ${motivoExtensao || 'sem fonte validada'}`);
      abortarAutomaticamente(crfMotivo(crfExecAtual()));
      return;
    }

    const opcaoEscolhida = opcaoStatusFinanceiro(
      select,
      origemEscolhida === 'XML' ? 'ACATAR_XML' : 'ACATAR_ERP',
      origemEscolhida === 'XML' ? 'utilizar os dados gerados pelo xml' : 'utilizar os dados gerados pelo erp',
    );
    if (!opcaoEscolhida) {
      pausarAutomacao(`A extensão autorizou ${origemEscolhida}, mas esta opção não existe na página. Nota não abortada.`, 'financeiro_opcao_ausente');
      return;
    }
    const assinaturaDecisao = `${origemEscolhida}|${opcaoEscolhida.value}|${motivoExtensao}`;
    if (!ficouEstavel('decisao-financeira-v33', assinaturaDecisao, 700)) return;
    const resumoFinanceiro = motivoExtensao;

    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    const jaEscolhido = select.value === opcaoEscolhida.value;
    const chaveEscolha = `${nota.nfKey}:divergencia_financeira:escolheu_${origemEscolhida.toLowerCase()}`;
    const chaveSalvar = `${nota.nfKey}:divergencia_financeira:salvou_${origemEscolhida.toLowerCase()}`;

    if (!jaEscolhido) {
      if (!selecionarStatusFinanceiro(select, opcaoEscolhida)) {
        pausarAutomacao(
          `Não consegui selecionar “Utilizar os dados gerados pelo ${origemEscolhida}”. ${resumoFinanceiro}`,
          'decisao_divergencia_financeira',
        );
        return;
      }

      alterarEstado((atual) => ({
        ...atual,
        tentativas: { ...atual.tentativas, [chaveEscolha]: 1 },
        etapa: 'selecionando_divergencia_financeira_por_vencimento',
        mensagem: `${resumoFinanceiro} ${origemEscolhida} selecionado conforme extensão financeira v3.3.`,
      }));
      return;
    }

    const descricaoAtual = normalizarTexto(select.selectedOptions?.[0]?.textContent || select.value);
    const assinaturaStatus = `${select.value}|${descricaoAtual}|${botaoProsseguir.disabled}|${botaoSalvar?.disabled || false}`;
    if (!ficouEstavel('status_divergencia_financeira', assinaturaStatus, 900)) return;

    if (botaoPronto(botaoProsseguir)) {
      solicitarAcao(
        `${nota.nfKey}:divergencia_financeira:prosseguir`,
        'divergencia_financeira_prosseguir',
        `${resumoFinanceiro} Usando dados do ${origemEscolhida}; clicando em Prosseguir.`,
        botaoProsseguir,
      );
      return;
    }

    // Quando o status ainda está Pendente, a Bluesoft exige salvar a escolha
    // antes de habilitar Prosseguir. Esse clique não troca de tela, por isso é
    // controlado separadamente de solicitarAcao().
    const jaSalvou = Number(estado.tentativas[chaveSalvar] || 0) >= 1;
    if (!jaSalvou && botaoPronto(botaoSalvar)) {
      try {
        clicarElemento(botaoSalvar);
        alterarEstado((atual) => ({
          ...atual,
          tentativas: { ...atual.tentativas, [chaveSalvar]: 1 },
          etapa: 'salvando_divergencia_financeira_por_vencimento',
          mensagem: `${origemEscolhida} selecionado pela regra de vencimento; salvando a decisão antes de Prosseguir.`,
        }));
      } catch (erroClique) {
        pausarAutomacao(
          `Não consegui salvar a escolha financeira: ${normalizarTexto(erroClique?.message || erroClique)}`,
          'decisao_divergencia_financeira',
        );
      }
      return;
    }

    if (jaSalvou) {
      const estadoAtual = lerEstado();
      const momento = estadoAtual.atualizadoEm ? Date.parse(estadoAtual.atualizadoEm) : 0;
      if (momento && Date.now() - momento > 15000) {
        pausarAutomacao(
          `A escolha “${descricaoAtual}” foi salva, mas a Bluesoft não habilitou Prosseguir. ${resumoFinanceiro}`,
          'decisao_divergencia_financeira',
        );
      }
    }
  }

  // 0.5.46: retry exclusivamente de leitura, após Retomar explícito.
  function crfPodeRepetirLeitura(r, p, rel, sessao, checkboxMarcado, statusOriginal, statusAtual, descricaoLimpa) {
    return !!r && !!p && !!rel && !!sessao && r.retomarLeituraId === p.id && !r.repeticoesLeitura &&
      !r.autorizacao && Array.isArray(r.bloqueios) && r.bloqueios.length === 0 &&
      rel.estado === 'erro' && !rel.completa && rel.analisados < rel.totalDivergencias &&
      rel.impeditivos === 0 && rel.aprovacoesConfirmadas === 0 && rel.aprovados.length === 0 &&
      /^Auditoria do item não confirmada: A leitura da grade Divergências ainda está sendo calculada para o item atual\.?$/i.test(rel.motivo || '') &&
      sessao.v === 1 && sessao.id === rel.execucao && sessao.nfKey === r.nfKey &&
      sessao.cid === p.cid && sessao.pedidoRobo === p.id && sessao.execucaoRobo === r.id &&
      sessao.fase === 'erro' && sessao.motivo === rel.motivo && sessao.pendente === null &&
      Array.isArray(sessao.keys) && sessao.keys.length === rel.totalDivergencias &&
      sessao.itens && Object.keys(sessao.itens).length === rel.analisados &&
      sessao.aprovados && Object.keys(sessao.aprovados).length === 0 &&
      checkboxMarcado === false && statusOriginal === statusAtual && descricaoLimpa === true;
  }

  function tratarDivergenciaItens() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('divergencia_itens_prosseguir', erro);
      return;
    }
    if (carregamentoVisivel()) return;

    const form = document.querySelector('#formDivergencia[action*="salvarDivergencia"]');
    const produtos = document.querySelector('#nfItemDivergenciaKeyProximo');
    const status = document.querySelector('#statusDivergenciaNotaFiscalKey');
    const statusAtual = document.querySelector('input[name="statusDivergenciaNotaFiscalKeyAtual"]');
    const botao = document.querySelector('#btn-prosseguir');
    if (!form || !produtos || !status || !statusAtual || !botao) return;
    // A grade é avaliada mesmo com AutoAprovar desligado. Não registrar antes do aborto.

    const r=crfExecAtual(), nota=notaAtual();
    if(!r){pausarAutomacao('CRF: execução ausente. Reinicie a fila na nova versão.');return;}
    // CRF 0.5.40: o formulário nativo é substituído na troca de item.
    // Uma ausência transitória não revoga a autorização da execução em andamento.
    const w=document.querySelector('#bsa-auto-aprovacao-wrapper');
    const checkbox=w?.querySelector('input[type="checkbox"]');
    const cid=form.querySelector('[name="conversationId"]')?.value;
    let p=r.pedidoVarredura;
    // Sessão diferente continua sendo motivo de pausa imediata, mesmo sem wrapper.
    if(p&&cid&&p.cid!==cid){pausarAutomacao('CRF: sessão da varredura mudou; não repetir aprovações.');return;}
    const assinaturaPonte=`${r.nfKey}|${r.id}|${p?.id||'inicio'}`;
    const pontePronta=!!w&&!!checkbox&&w.dataset.crfProtocolo==='2';
    if(!pontePronta){
      const detalhe=!w?'controle ausente':!checkbox?'checkbox ausente':`protocolo ${w.dataset.crfProtocolo||'ausente'} (esperado 2)`;
      if(p){
        if(ficouEstavel('crf_ponte_sem_prova',assinaturaPonte,60000))pausarAutomacao(`CRF: comunicação com a varredura interrompida há 60 s (${detalhe}). Pedido já solicitado; não repetir aprovações.`);
      }else if(ficouEstavel('crf_ext_ausente',assinaturaPonte,12000))pausarAutomacao(`CRF: extensão de divergências indisponível (${detalhe}). Nenhuma varredura solicitada nesta execução.`, 'extensao_divergencias_ausente');
      return;
    }
    estabilidadePorChave.delete('crf_ext_ausente');
    if(!cid){pausarAutomacao('CRF: sessão da divergência não identificada.');return;}
    if(!p){
      if(!ficouEstavel('crf_iniciar_varredura',`${r.id}|${cid}|${produtos.options.length}`,1200))return;
      if(checkbox.checked){pausarAutomacao('CRF: outra varredura já ativa; não vou assumir a execução.');return;}
      p={id:ABA_ID+'-'+Date.now(),nfKey:r.nfKey,execucaoRobo:r.id,cid,em:Date.now(),somenteAnalise:!lerAjustes().autoAprovacaoDivergencias||r.bloqueios.length>0};
      crfAtualizar(x=>({...x,pedidoVarredura:p}));
      w.dataset.crfPedidoRobo=JSON.stringify(p);
      clicarElemento(checkbox);return;
    }
    let rel;try{rel=JSON.parse(w.dataset.crfVarredura||'null');}catch(_){}
    if(!crfRelatorioValido(rel,p,cid)){
      // Mesmo relógio da ausência do wrapper. Só um relatório válido o zera.
      // Não contar desde o início do pedido: o DOM pode ser reconstruído muitas vezes.
      if(ficouEstavel('crf_ponte_sem_prova',assinaturaPonte,60000))pausarAutomacao('CRF: 60 s sem relatório válido da varredura solicitada. Não avançar nem repetir aprovações.');return;
    }
    estabilidadePorChave.delete('crf_ponte_sem_prova');
    if(['varrer','aprovar','concluida'].includes(rel.estado)){
      if(Date.now()-rel.atualizadoEm>60000)pausarAutomacao('CRF: varredura sem progresso; confira a tela antes de retomar.');
      return;
    }
    if(!['bloqueada','erro','interrompida','somente_analise'].includes(rel.estado)){pausarAutomacao('CRF: estado de varredura desconhecido.');return;}
    if (r.retomarLeituraId === p.id) {
      let sessao; try { sessao = JSON.parse(sessionStorage.getItem('crf:divergencias:varredura:v1') || 'null'); } catch {}
      const descricao = form.querySelector('[name="descricaoDivergencia"]');
      const podeRepetir = crfPodeRepetirLeitura(r, p, rel, sessao, checkbox.checked, statusAtual.value, status.value, !descricao || descricao.value === descricao.defaultValue);
      if (podeRepetir) {
        crfAtualizar(x => ({ ...x, pedidoVarredura: null, retomarLeituraId: null, repeticoesLeitura: 1 }));
        estabilidadePorChave.delete('crf_iniciar_varredura');
        registrar('CRF: nova varredura de leitura após Retomar; tentativa única, sem aprovações anteriores confirmadas nesta execução.', 'info');
        return;
      }
      crfAtualizar(x => ({ ...x, retomarLeituraId: null }));
      if (!r.bloqueios.length && !rel.impeditivos) {
        pausarAutomacao('CRF: varredura encerrada; nova leitura não autorizada (limite de uma tentativa ou segurança da execução). Confira a tela ou use Pular f. téc. com AutoAbortar. Motivo original: ' + rel.motivo, 'varredura_tecnica_encerrada');
        return;
      }
    }
    crfConsumirVarredura(rel);
    const atual=crfExecAtual();
    const tecnico=!rel.completa||rel.inconclusivos>0||['erro','interrompida'].includes(rel.estado);
    if(atual.bloqueios.length){abortarAutomaticamente(crfMotivo(atual),{falhaTecnica:tecnico});return;}
    pausarAutomacao(tecnico?'CRF: varredura inconclusiva. '+rel.motivo:'CRF: somente análise concluída, sem autorização para aprovar.', tecnico ? 'varredura_tecnica_encerrada' : 'decisao_manual_necessaria');
  }

  function tratarFinalRomaneio() {
    const formRomaneio = document.querySelector('#formRomaneio[action*="salvarRomaneio"]');
    const salvarRomaneio = document.querySelector('#btnSalvarRomaneioMantendoNaMesmaTela');
    if (!formRomaneio || !salvarRomaneio) return;

    const estado = lerEstado();
    if (estado.etapa === 'aguardando_fechamento_romaneio') return;
    const nota = notaAtual(estado);
    const nfKey = somenteNumeros(nota?.nfKey);
    const nfKeyComprovada = nfKeyDaPagina() || lerNfKeyRegistradaNaJanela();
    if (!nfKey || nfKey !== nfKeyComprovada) {
      pausarAutomacao('Não foi possível comprovar a identidade da NF no Romaneio (URL/campo/sessionStorage); Shift+A NÃO foi enviado.');
      return;
    }

    const r=crfExecAtual(estado,nota), decisao=crfDecisaoFinal(r);
    if(!decisao.ok){if(decisao.tecnica)pausarAutomacao('CRF: '+decisao.motivo);else abortarAutomaticamente(decisao.motivo);return;}
    const botaoAutoLib = document.getElementById('btnAutoLiberarRecebimento');
    if (!botaoAutoLib || botaoAutoLib.disabled || botaoAutoLib.dataset.crfProtocolo!=='2') {
      if (ficouEstavel('romaneio_aguardando_autolib', nfKey, 8000)) {
        pausarAutomacao('O botão LIBERAR PARA RECEBER da extensão v1.0.9 não apareceu no Romaneio.');
      }
      return;
    }

    // Usa o MESMO atalho da extensão; não abre Status nem salva nada pelo robô.
    const solicitadoEm = Date.now();
    crfAtualizar(x=>({...x,autorizacao:{nfKey,execucao:x.id,em:solicitadoEm}}));
    window.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'A', code: 'KeyA', shiftKey: true, bubbles: true, cancelable: true,
    }));

    let operacaoId = '';
    try {
      const sinal = JSON.parse(localStorage.getItem(CHAVE_SINAL_AUTOLIB) || 'null');
      if (String(sinal?.nfKey) === nfKey
        && typeof sinal?.operacaoId === 'string'
        && Number(sinal?.criadoEm) >= solicitadoEm - 1500) {
        operacaoId = sinal.operacaoId;
      }
    } catch {}
    if (!operacaoId) {
      pausarAutomacao('Shift+A enviado, mas a AutoLib não confirmou o início. Confira o Romaneio antes de retomar.');
      return;
    }

    salvarEstado({
      ...lerEstado(),
      etapa: 'aguardando_fechamento_romaneio',
      ultimaTela: 'final_romaneio',
      liberacaoRomaneioId: operacaoId,
      liberacaoRomaneioIniciadaEm: solicitadoEm,
      mensagem: 'Shift+A enviado. Aguardando o retorno nativo do Salvar ou a confirmacao Receber da propria nota na consulta.',
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      aberturaSolicitadaEm: 0,
    });
    atualizarNotaAtual(item => ({
      ...item,
      status: 'liberando_romaneio',
      detalheStatus: 'AutoLib iniciada via Shift+A; aguardando confirmação.',
    }));
    registrar(`AutoLib acionada via Shift+A para NF ${nfKey}; aguardando fechamento e confirmação.`, 'info');
  }

  function limparTentativaAtual(etapa) {
    alterarEstado((estado) => {
      const nota = notaAtual(estado);
      if (!nota) return estado;
      const tentativas = { ...estado.tentativas };
      delete tentativas[`${nota.nfKey}:${etapa}`];
      return { ...estado, tentativas };
    });
  }

  function iconeStatusPendenteDaLinha(linha) {
    return Array.from(linha?.querySelectorAll('[onclick*="alterarStatusDeRecebimento"]') || [])
      .find((elemento) => {
        const texto = normalizarComparacao(
          `${elemento.textContent} ${elemento.getAttribute('title')} ${elemento.querySelector('[title]')?.getAttribute('title')}`,
        );
        return texto.includes('pendente');
      }) || null;
  }

  function linhaBrutaPeloNfKey(nfKey) {
    const chave = somenteNumeros(nfKey);
    if (!chave || paginaAtual() !== 'consulta') return null;

    return linhasBrutasDaConsulta()
      .find((linha) => somenteNumeros(nfKeyDaLinha(linha)) === chave)
      || null;
  }

  function concluirStatusRecebimentoConfirmado(nota, motivo) {
    if (!nota) return false;

    limparTentativaAtual('status_recebimento_salvar');

    // FIREBASE STATUS RECEBIMENTO
    limparStatusFirebasePendente(nota.nfKey);
    gravarStatusRecebimentoFirebaseDiscretamente(nota, 'Receber');

    finalizarNotaAtual(
      'concluida',
      motivo,
    );

    return true;
  }

  // O fechamento não é prova do salvamento e tampouco deve bloquear uma NF
  // comprovadamente salva. Requisitos: (1) sinal Salvar da MESMA operação;
  // (2) mesma nfKey na consulta; (3) status Receber estável. Só então tentamos
  // fechar o popup pelo controlador e avançar a fila, sem repetir Salvar.
  function fecharJanelaDeNotaConfirmada() {
    const popup = janelaNota;
    if (!popup) return;
    try {
      if (!popup.closed) popup.close();
      if (!popup.closed) {
        // Uma segunda tentativa isolada não repete qualquer ação financeira.
        window.setTimeout(() => {
          try { if (!popup.closed) popup.close(); } catch {}
        }, 350);
      }
    } catch (erro) {
      console.warn('[Robô Lançador] Popup confirmado, mas o navegador bloqueou o fechamento:', erro);
    }
    // A próxima NF não fica bloqueada por uma janela antiga já confirmada.
    janelaNota = null;
  }

  // A Bluesoft pode retirar a nota da grade após o Salvar.
  // Se houver sinal válido da AutoLib mas não houver status verificável,
  // a fila segue como NÃO CONFIRMADA, nunca como Receber, sem escrever Firebase.
  function liberarNotaSalvaSemComprovacao(estado, nota) {
    if (!lerAjustes().autoAbortar) {
      pausarPorAutoAbortarDesligado(
        `Salvar sinalizado para nfKey ${nota.nfKey}, mas sem status Receber na grade. `
        + 'Não repetirei Salvar/Shift+A; confira a operação antes de retomar.'
      );
      return true;
    }
    fecharJanelaDeNotaConfirmada();
    finalizarNotaAtual('nao_confirmada',
      `AutoLib informou que Salvar foi acionado para nfKey ${nota.nfKey}, mas a NF não está na grade para confirmar Receber. Não registrei recebimento no Firebase. Verifique posteriormente na Bluesoft.`);
    return true;
  }

  function confirmarLiberacaoRomaneioPelaConsulta(estado) {
    if (estado.etapa !== 'aguardando_fechamento_romaneio') return false;
    const nota = notaAtual(estado);
    if (!nota) return true;
    const inicio = Number(estado.liberacaoRomaneioIniciadaEm || 0);
    const nfKey = somenteNumeros(nota.nfKey);
    let sinalValido = false;
    let salvarAcionadoEm = 0;
    try {
      const sinal = JSON.parse(localStorage.getItem(CHAVE_SALVAR_AUTOLIB) || 'null');
      salvarAcionadoEm = Number(sinal?.acionadoEm || 0);
      sinalValido = String(sinal?.nfKey) === nfKey
        && sinal?.operacaoId === estado.liberacaoRomaneioId
        && Number(sinal?.acionadoEm) >= inicio;
    } catch {}

    // Retorno NATIVO da Bluesoft (setReturnBuscar + close) observado no Status.
    // A grade pode ter sido substituida pelo JSON; a identidade vem da nfKey
    // original e do operacaoId exclusivo criado no Shift+A. Clique sozinho
    // em Salvar NUNCA entra por este caminho.
    let retornoNativoValido = false;
    try {
      const retorno = JSON.parse(localStorage.getItem(CHAVE_CONFIRMACAO_NATIVA_AUTOLIB) || 'null');
      const confirmadoEm = Number(retorno?.confirmadoEm || 0);
      retornoNativoValido = sinalValido
        && String(retorno?.nfKey) === nfKey
        && retorno?.operacaoId === estado.liberacaoRomaneioId
        && Number(retorno?.acionadoEm) === salvarAcionadoEm
        && retorno?.fechamentoNativo === true
        && retorno?.atualizacaoNativa === true
        && retorno?.origem === 'bluesoft_retorno_nativo'
        && confirmadoEm >= salvarAcionadoEm
        && confirmadoEm >= inicio
        && Date.now() >= confirmadoEm
        && Date.now() - confirmadoEm < 90000;
    } catch {}
    if (retornoNativoValido) {
      fecharJanelaDeNotaConfirmada();
      concluirStatusRecebimentoConfirmado(
        nota,
        'AutoLib: Bluesoft executou o retorno nativo do Salvar (atualizacao da consulta e fechamento do Status), NF '+nfKey+' confirmada por operacaoId.'
      );
      return true;
    }

    const romaneioFechou = Boolean(janelaNota && janelaNota.closed);
    if (sinalValido && !carregamentoVisivel() && document.querySelector('#formIndex, #dados, #dadosNotaFiscal')) {
      const linha = linhaBrutaPeloNfKey(nfKey);
      // Uma pesquisa nova pode remover a linha da grade sem que a NF
      // tenha sido recebida. NUNCA confundir linha ausente com sucesso.
      const aindaPendente = linha && iconeStatusPendenteDaLinha(linha);
      const statusNaGrade = linha ? estadoDaLinhaConsultaJson(linha) : null;
      const textoStatus = normalizarComparacao(statusNaGrade?.statusRecebimento || '');
      const statusRecebido = Boolean(
        linha && !aindaPendente && !statusNaGrade.canceladaSefaz && (
          statusNaGrade.recebimentoConfirmado ||
          /^(receber|recebido|recebida|recebimento concluido)\b/.test(textoStatus)
        )
      );
      if (statusRecebido) {
        const assinatura = `${nfKey}|${estado.liberacaoRomaneioId}|status-receber-confirmado`;
        if (ficouEstavel(`autolib-confirmada:${nfKey}`, assinatura, 1200)) {
          fecharJanelaDeNotaConfirmada();
          concluirStatusRecebimentoConfirmado(
            nota,
            'AutoLib: Salvar sinalizado, NF confirmada como Receber na consulta; janela encerrada pelo controlador.',
          );
        }
        return true;
      }
    }

    // Depois do sinal de Salvar, a linha pode sair da grade por filtro ou
    // atualização do ERP. Nunca esperamos indefinidamente nem supomos êxito.
    // Evitamos repetir Salvar/Shift+A; avançamos como não confirmada.
    if (sinalValido && !carregamentoVisivel() && !linhaBrutaPeloNfKey(nfKey)
      && salvarAcionadoEm && Date.now() - salvarAcionadoEm >= Math.max(TEMPO_ACEITAR_SEM_COMPROVACAO_MS, TEMPO_MAXIMO_LIBERACAO_ROMANEIO)) {
      return liberarNotaSalvaSemComprovacao(estado, nota);
    }

    const inicioLimite = sinalValido ? Math.max(inicio, salvarAcionadoEm) : inicio;
    if (inicioLimite && Date.now() - inicioLimite >= TEMPO_MAXIMO_LIBERACAO_ROMANEIO) {
      pausarAutomacao(
        'AutoLib sem retorno nativo ou confirmação Receber na consulta após o limite. Não repeti Shift+A nem Salvar para evitar duplicidade. Confira a Bluesoft.',
        'autolib_sem_confirmacao',
      );
      return true;
    }

    const mensagem = !sinalValido
      ? 'Shift+A acionado; aguardando a extensão confirmar Salvar.'
      : !linhaBrutaPeloNfKey(nfKey)
        ? 'Salvar acionado; NF saiu da grade. Aguardando confirmacao nativa da Bluesoft para nao registrar OK indevidamente.'
        : romaneioFechou
          ? 'Romaneio fechado; aguardando o status Receber na consulta.'
          : 'Salvar acionado; aguardando status Receber na consulta para fechar o Romaneio.';
    if (estado.mensagem !== mensagem) salvarEstado({ ...estado, mensagem });
    return true;
  }

  function monitorarConsulta() {
    const estado = lerEstado();
    if (preCadastroEmCurso && !mesmaExecucaoCadastroPre(preCadastroEmCurso, estado, notaAtual(estado))) cancelarCadastroPre();
    if (!estado.executando || !estado.fila.length) return;
    if (estado.indiceAtual >= estado.fila.length || estado.etapa === 'fila_concluida') return;

    if (estado.controladorId && estado.controladorId !== ABA_ID) return;
    if (estado.pausado) {
      adiarFalhaTecnicaPeloControlador(estado);
      return;
    }

    if (confirmarLiberacaoRomaneioPelaConsulta(estado)) return;
    if (janelaNota && janelaNota.closed && (estado.recuperacaoPedidos && ['voltando', 'desvinculando'].includes(estado.recuperacaoPedidos.fase)
      || /:pedidos:vincular$/.test(estado.acaoAtual || ''))) {
      pausarFalhaTecnicaPedidos('A janela fechou antes da confirmação da operação de pedidos. Confira a NF antes de continuar.');
      return;
    }

    if (['pesquisando_chave', 'aguardando_comprador_chave'].includes(estado.etapa)) {
      acompanharPesquisaDaChaveAtual();
      return;
    }

    if (['fila_mapeada', 'proxima_nota', 'repetir_abertura', ETAPA_PRE_CADASTRO].includes(estado.etapa)) {
      prepararOuAbrirNotaAtual();
      return;
    }

    if (estado.etapa === 'abrindo_tela_recebimento') {
      const inicio = Number(estado.aberturaSolicitadaEm || 0);
      if (inicio && Date.now() - inicio >= TEMPO_MAXIMO_ABERTURA) {
        if (estado.recuperacaoPedidos) { pausarFalhaTecnicaPedidos('A janela da NF não respondeu durante a recuperação de pedidos.'); return; }
        if (!lerAjustes().autoAbortar) {
          pausarPorAutoAbortarDesligado('A tela de recebimento não respondeu dentro de 20 segundos.');
          return;
        }
        if (janelaNota && !janelaNota.closed) {
          try {
            janelaNota.close();
          } catch {
            // A segunda tentativa reutilizará o mesmo nome de janela.
          }
        }
        janelaNota = null;
        falharEtapa('abrir_recebimento', 'A tela não respondeu dentro de 20 segundos.');
      }
    }

  }

  // V0.5.25: o retorno nativo "Nenhum pedido foi encontrado" pode ser
  // resultado definitivo da recuperação, e não falha de comunicação.
  // Exige mensagem exclusiva, identidade e a tela vazia já reconhecida.
  // Nunca usa apenas a ausência temporária do X ou uma grade ainda montando.
  function tratarSemPedidoNativoNaRecuperacao(tela, estado, rec) {
    const nota = notaAtual(estado);
    const nf = somenteNumeros(nota?.nfKey);
    const chave = `sem_pedido_nativo_recuperacao:${nf}:${rec?.iniciadaEm || 0}`;
    const form = document.querySelector('#formExibePedidos');
    const erro = normalizarComparacao(mensagemErroVisivel());
    const nfForm = somenteNumeros(form?.querySelector('input[name="nfKey"], input[name="notaFiscalKey"]')?.value);
    const botaoOutros = Array.from(form?.querySelectorAll('button') || [])
      .find(botao => String(botao.getAttribute('onclick') || '').includes('vincularOutrosPedidos'));
    const comprovado = rec && ['voltando', 'desvinculando'].includes(rec.fase)
      && nf && somenteNumeros(rec.nfKey) === nf
      && tela === 'pedidos_sem_pedido' && form && botaoOutros
      && !carregamentoVisivel() && !erroFatalDaPagina()
      && /^nenhum pedido foi encontrado[.!]?$/.test(erro)
      && nfForm === nf && nfKeyDaPagina() === nf
      && !document.querySelector('#dadosPedidos tbody tr, input[name="pedidoKeys"], '
        + '#formPedidos, #formExibeItensNaoPedidos, #btnVincular, #btnProsseguirParaEditarItens, '
        + '[onclick*="desvincularPedido"]');
    if (!comprovado) {
      estabilidadePorChave.delete(chave);
      return false;
    }
    // Espera a mesma prova permanecer na tela por 1,8s. Enquanto isso,
    // não deixar o tratamento genérico de erros antecipar a pausa técnica.
    if (!ficouEstavel(chave, `${nf}|${nfForm}|${erro}|${rec.fase}`, 1800)) return true;
    registrar('Bluesoft confirmou ausência de pedidos durante a recuperação; tela vazia estabilizada. Nenhum X ou vínculo será repetido.', 'info');
    registrarFalhaCorrecaoPedidos('Sem pedido: Nenhum pedido foi encontrado pela Bluesoft após a recuperação.', true);
    return true;
  }

  function monitorarFluxoRecebimento() {
    const estado = lerEstado();
    if (documentoEncerradoParaRobo) return;
    if (!estado.executando || estado.pausado || !notaAtual(estado)) return;
    if (document.readyState !== 'complete') return;
    if (!conferirIdentidadeDaNota()) return;

    const rec = recuperacaoPedidosDaNota(notaAtual(estado), estado);
    const emCorrecao = rec && ['voltando', 'desvinculando'].includes(rec.fase);
    const acaoPedidos = /:recuperacao_pedidos:|:pedidos:(?:vincular|buscar_outros)$/.test(estado.acaoAtual || '');
    // A tela de vínculos vazia pode ser o retorno da tentativa de vínculo.
    // Não esperar 60s ignorando um botão nativo de pesquisa disponível.
    if (!emCorrecao && acaoPedidos && !carregamentoVisivel() && !erroFatalDaPagina()
      && detectarTelaDoFluxo() === 'pedidos_sem_pedido') {
      // Durante o clique anterior, aguardar a troca do documento (ou a
      // resposta nativa explícita); não atuar sobre uma montagem transitória.
      tratarPedidosSemPedido();
      // O retorno antecipado desta tela não pode impedir o watchdog.
      const depois = lerEstado();
      if (depois.executando && !depois.pausado && depois.acaoAtual === estado.acaoAtual &&
        crfBuscaOutrosExpirou(depois)) {
        crfEncerrarCapturaBuscaOutros();
        pausarFalhaTecnicaPedidos('A busca de pedidos não retornou confirmação em 60 segundos; ausência de pedidos não comprovada.');
      }
      return;
    }
    if (emCorrecao) {
      const telaCorrecao = detectarTelaDoFluxo();
      const desde = Number(rec.aguardandoDesde || estado.acaoSolicitadaEm || rec.iniciadaEm || 0);
      // Resultado negativo nativo comprovado também encerra a recuperação.
      if (tratarSemPedidoNativoNaRecuperacao(telaCorrecao, estado, rec)) return;
      // Primeiro conferir resultado positivo, mesmo se o relógio venceu.
      if (!carregamentoVisivel() && telaCorrecao === 'selecao_pedidos' && conferirRetornoASelecaoAposCorrecao()) {
        const atual = lerEstado();
        salvarEstado({ ...atual, acaoAtual: '', acaoSolicitadaEm: 0, ultimaTela: '' });
        return;
      }
      if (lerEstado().pausado) return;
      if (desde && Date.now() - desde >= TEMPO_MAXIMO_CORRECAO_PEDIDOS) {
        pausarFalhaTecnicaPedidos(`A Bluesoft não confirmou a etapa de recuperação em 60 segundos${rec.pedidoPendente ? ` (pedido ${rec.pedidoPendente})` : ''}.`);
        return;
      }
      if (carregamentoVisivel()) return;
      if (mensagemErroVisivel() || erroFatalDaPagina()) {
        pausarFalhaTecnicaPedidos(`A Bluesoft respondeu com erro durante a recuperação: ${mensagemErroVisivel() || erroFatalDaPagina()}.`);
        return;
      }
      if (document.querySelector('#formExibePedidos')) tratarDesvinculacaoCorretivaDePedidos();
      return; // Nunca tratar DOM transitório como ausência de pedido.
    }
    if (acaoPedidos && Number(estado.acaoSolicitadaEm || 0) > 0
      && Date.now() - Number(estado.acaoSolicitadaEm) >= TEMPO_MAXIMO_CORRECAO_PEDIDOS) {
      pausarFalhaTecnicaPedidos('A Bluesoft não confirmou a vinculação em 60 segundos.');
      return;
    }
    if (!acaoPedidos && estado.acaoAtual
      && Number(estado.acaoSolicitadaEm || 0) > 0
      && Date.now() - Number(estado.acaoSolicitadaEm) >= TEMPO_MAXIMO_TRANSICAO) {
      const etapaFalha = String(estado.etapa || '').replace(/^executando_/, '') || 'transicao_recebimento';
      falharEFechar(etapaFalha, 'A Bluesoft permaneceu mais de 20 segundos sem concluir o avanço solicitado.');
      return;
    }

    const erroFatal = erroFatalDaPagina();
    if (erroFatal) {
      if (acaoPedidos) { pausarFalhaTecnicaPedidos(`A página respondeu com erro durante o vínculo (${erroFatal}).`); return; }
      falharEFechar('abrir_recebimento', `A página respondeu com erro (${erroFatal}).`);
      return;
    }

    const tela = detectarTelaDoFluxo();
    if (acaoPedidos && (carregamentoVisivel() || tela === 'recebimento_desconhecido' || tela === 'pedidos_sem_pedido')) return;
    if (acaoPedidos && tela === 'selecao_pedidos' && estado.acaoAtual.endsWith(':pedidos:vincular')) {
      if (mensagemErroVisivel()) pausarFalhaTecnicaPedidos(`Erro após solicitar vínculo: ${mensagemErroVisivel()}`);
      return; // solicitação já enviada: não repita o vínculo nem interprete a seleção antiga
    }
    const mensagens = {
      dados_basicos: 'Aguardando os dados básicos e as datas estabilizarem.',
      rodape_calculo_imposto: 'Tela de cálculo do imposto reconhecida; aguardando os valores estabilizarem para Prosseguir.',
      frete: 'Aguardando a Bluesoft terminar os ajustes automáticos do frete.',
      selecao_pedidos: 'Aguardando a análise automática selecionar o pedido correto.',
      pedidos_sem_pedido: 'Nenhum vínculo atual; buscando pedidos disponíveis antes de classificar.',
      pedidos_vinculados: 'Conferindo se restou algum item sem vínculo.',
      itens_nao_encontrados: 'Itens não encontrados no(s) pedido(s): tentando uma única correção do vínculo; se persistir, abortando a nota.',
      divergencia_regras_fiscais_regra_diferente: 'Divergência fiscal com opção “Prosseguir com regras diferentes”; esta opção só será tentada uma vez.',
      divergencia_regras_fiscais: 'Conferindo divergências de regras fiscais antes de reprocessar os pedidos.',
      itens_impostos: 'Tela de impostos reconhecida; preparando avanço direto.',
      itens_bloqueados_custo_preco: 'Itens bloqueados por diferença de custo/preço; aplicando a política escolhida antes da fila.',
      totalizacao: 'Conferindo diferenças e itens não pedidos na totalização.',
      divergencia_financeira: 'Conferindo o status de aprovação da divergência financeira.',
      divergencia_itens: 'Conferindo o status já salvo da divergência de cada produto.',
      final_romaneio: 'Romaneio final reconhecido.',
      nota_indisponivel_recebimento: 'Nota não está mais disponível para recebimento; confirmando antes de pular para a próxima.',
      recebimento_desconhecido: 'Aguardando a Bluesoft terminar de montar a próxima tela.',
    };
    reconhecerTelaNoEstado(tela, mensagens[tela] || `Tela reconhecida: ${tela}.`);

    if (tela === 'dados_basicos') tratarDadosBasicos();
    else if (tela === 'rodape_calculo_imposto') tratarRodapeCalculoImposto();
    else if (tela === 'frete') tratarFrete();
    else if (tela === 'selecao_pedidos') tratarSelecaoPedidos();
    else if (tela === 'pedidos_sem_pedido') tratarPedidosSemPedido();
    else if (tela === 'pedidos_vinculados') tratarPedidosVinculados();
    else if (tela === 'itens_nao_encontrados') tratarItensNaoEncontrados();
    else if (tela === 'divergencia_regras_fiscais_regra_diferente') tratarProsseguirComRegraDiferente();
    else if (tela === 'divergencia_regras_fiscais') tratarDivergenciaRegrasFiscais();
    else if (tela === 'itens_impostos') tratarItensImpostos();
    else if (tela === 'itens_bloqueados_custo_preco') tratarItensBloqueadosCustoPreco();
    else if (tela === 'totalizacao') tratarTotalizacao();
    else if (tela === 'divergencia_financeira') tratarDivergenciaFinanceira();
    else if (tela === 'divergencia_itens') tratarDivergenciaItens();
    else if (tela === 'final_romaneio') tratarFinalRomaneio();
    else if (tela === 'nota_indisponivel_recebimento') {
      const assinatura = [
        nfKeyDaPagina(),
        Boolean(document.querySelector('#formConsultaNotaFiscal')),
        Boolean(document.querySelector('#tab')),
        normalizarTexto(document.title),
      ].join('|');

      if (ficouEstavel('nota_indisponivel_recebimento', assinatura, 1600)) {
        pularNotaIndisponivelAutomaticamente(
          'Nota não está mais disponível no fluxo de recebimento (provavelmente já finalizada, cancelada ou alterada por outro usuário). Nota ignorada automaticamente.'
        );
      }
    }
    else if (tela === 'recebimento_desconhecido'
      && ficouEstavel('recebimento_desconhecido', normalizarTexto(document.body?.innerText).slice(0, 1000), 7000)) {
      registrar('Tela desconhecida estável por 7 segundos; pulando a nota atual.', 'aviso');
      abortarAutomaticamente(
        'Tela de recebimento desconhecida. Política fixa: pular atual e seguir para a próxima.',
      );
    }
  }

  function monitorar() {
    if (documentoEncerradoParaRobo) return;
    if (!deveExecutarRoboNestaPagina()) return;
    if (monitorOcupado) return;
    monitorOcupado = true;
    try {
      const pagina = paginaAtual();

      if (pagina === 'consulta') {
        monitorarConsulta();
      } else if (pagina !== 'status_recebimento' && ehJanelaDoFluxo()) {
        // A URL deixou de ser autoridade. Dentro da janela da nota,
        // reconhecemos a etapa pelo conteúdo real carregado pela Bluesoft.
        monitorarFluxoRecebimento();
      }

      atualizarPainel();
      atualizarMarcacoesDaGrade();
    } catch (erro) {
      const estado = lerEstado();
      if (estado.executando && !estado.pausado && notaAtual(estado)) {
        pausarAutomacao(
          `Erro interno do robô nesta tela: ${normalizarTexto(erro?.message || erro)} Baixe o HTML antes de retomar.`,
          'erro_interno_robo',
        );
      }
    } finally {
      monitorOcupado = false;
    }
  }

  function baixarHtmlDaTela() {
    const cabecalho = [
      'ROBÔ LANÇADOR DE NOTAS — CAPTURA DE HTML',
      `Gerado em: ${new Date().toISOString()}`,
      `URL: ${location.href}`,
      `Título: ${document.title}`,
      `Página reconhecida: ${paginaAtual()}`,
      '',
      '===== INÍCIO DO HTML =====',
      '',
    ].join('\n');
    const conteudo = `${cabecalho}${document.documentElement.outerHTML}\n\n===== FIM DO HTML =====\n`;
    const arquivo = new Blob([conteudo], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(arquivo);
    const link = document.createElement('a');
    link.href = url;
    link.download = `html-bluesoft-${paginaAtual()}-${Date.now()}.txt`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    registrar(`HTML da página “${paginaAtual()}” baixado para diagnóstico.`, 'info');
  }

  function statusVisual(estado) {
    if (estado.etapa === 'fila_concluida') return { texto: 'Concluído', classe: 'concluido' };
    if (estado.pausado && etapaTecnicaAdiavel(estado.etapa) && podeAdiarFalhaTecnicaPedidos()) return { texto: 'Adiando', classe: 'executando' };
    if (estado.pausado) return { texto: 'Pausado', classe: 'pausado' };
    if (estado.executando) return { texto: 'Executando', classe: 'executando' };
    return { texto: 'Parado', classe: 'parado' };
  }

  function atualizarFiltrosERelatorio() {
    if (!painel) return;
    const estado = lerEstado();
    const filaAtiva = estado.executando && estado.indiceAtual < estado.fila.length;
    const nomes = nomesDisponiveisCompradores();
    const selecao = lerSelecaoCompradores();
    const ignorados = new Set(lerIgnoradosCrf().map(normalizarComparacao));
    const selecionados = new Set(selecao.nomes.map(normalizarComparacao));
    const todos = selecao.modo === 'todos';
    const resumo = painel.querySelector('[data-rln="compradores-resumo"]');
    const textoResumo = todos
      ? `👥 Compradores para lançar — ${nomes.filter(compradorEstaSelecionado).length}/${nomes.length} permitidos`
      : `👥 Compradores para lançar — ${nomes.filter(compradorEstaSelecionado).length} selecionado(s) e permitido(s)`;
    if (resumo && resumo.textContent !== textoResumo) resumo.textContent = textoResumo;
    const listaCompradores = painel.querySelector('[data-rln="compradores-lista"]');
    if (listaCompradores) {
      const html = nomes.map(nome => `<label><input type="checkbox" data-rln-comprador="${escaparHtml(nome)}"
        ${!ignorados.has(normalizarComparacao(nome)) && (todos || selecionados.has(normalizarComparacao(nome))) ? 'checked' : ''} ${filaAtiva || ignorados.has(normalizarComparacao(nome)) ? 'disabled' : ''}>
        <span>${escaparHtml(nome)}${ignorados.has(normalizarComparacao(nome)) ? ' (ignorado)' : ''}</span></label>`).join('')
        || '<small>Abra a consulta com a extensão Comprador ativa para carregar os nomes.</small>';
      if (listaCompradores.dataset.rlnAssinatura !== html) {
        listaCompradores.innerHTML = html;
        listaCompradores.dataset.rlnAssinatura = html;
      }
    }
    const listaIgnorados = painel.querySelector('[data-rln="compradores-ignorados"]');
    if (listaIgnorados) {
      const opcoes = new Map([...nomes,...lerIgnoradosCrf()].map(n => [normalizarComparacao(n),n]));
      const html = [...opcoes.values()].sort((a,b)=>a.localeCompare(b,'pt-BR')).map(n => `<label><input type="checkbox" data-rln-ignorado="${escaparHtml(n)}" ${ignorados.has(normalizarComparacao(n))?'checked':''} ${filaAtiva?'disabled':''}><span>${escaparHtml(n)}</span></label>`).join('');
      if (listaIgnorados.dataset.rlnAssinatura !== html) { listaIgnorados.innerHTML=html; listaIgnorados.dataset.rlnAssinatura=html; }
    }
    for (const chave of ['compradores-todos', 'compradores-nenhum']) {
      const botao = painel.querySelector(`[data-rln="${chave}"]`);
      if (botao) botao.disabled = filaAtiva;
    }

    const registros = registrosDoRelatorio();
    const contador = painel.querySelector('[data-rln="divergencias-total"]');
    if (contador && contador.textContent !== String(registros.length)) contador.textContent = String(registros.length);
    const seletor = painel.querySelector('[data-rln="relatorio-comprador"]');
    if (!seletor || !painel.querySelector('.rln-relatorio')?.open) return;
    const visao = crfDistribuirRelatorio(registros);
    const nomesRelatorio = visao.nomes;
    const anterior = seletor.value || '__todos__';
    const htmlOpcoes = '<option value="__todos__">Todos (separados por comprador)</option>'
      + nomesRelatorio.map(nome => `<option value="${escaparHtml(nome)}">${escaparHtml(nome)}</option>`).join('');
    if (seletor.dataset.rlnAssinatura !== htmlOpcoes) {
      seletor.innerHTML = htmlOpcoes;
      seletor.dataset.rlnAssinatura = htmlOpcoes;
      seletor.value = nomesRelatorio.includes(anterior) ? anterior : '__todos__';
    }
    const comprador = seletor.value || '__todos__';
    const itens = registrosDoCompradorRelatorio(comprador, visao);
    const containerItens = painel.querySelector('[data-rln="relatorio-itens"]');
    if (containerItens) {
      const html = itens.map(item => {
        // Havendo dois tipos, o resumo mantém ambos. É possível substituir
        // manualmente por uma categoria única quando necessário.
        const visiveis = item.tiposVisiveis || item.tipos;
        const confirmados = item.crfContagens?.grupos?.sem_pedido?.confirmados;
        const detalhe = visiveis.includes('sem_pedido') && Array.isArray(confirmados)
          ? confirmados.filter(x => comprador === '__todos__' || normalizarComparacao(x.comprador) === normalizarComparacao(comprador))
            .map(x => [x.comprador, x.codigo, item.crfItensSemPedido?.[x.linha - 1]?.descricao].filter(Boolean).join(' · ')).join('\n')
          : '';
        const valorSelect = item.tipos.length === 1 ? item.tipos[0] : '';
        const opcoes = `<option value="" disabled ${!valorSelect ? 'selected' : ''}>${escaparHtml(visiveis.map(x => TIPOS_DIVERGENCIA[x]).join(' / '))}</option>`
          + Object.entries(TIPOS_DIVERGENCIA).map(([tipo, rotulo]) =>
            `<option value="${tipo}" ${tipo === valorSelect ? 'selected' : ''}>${escaparHtml(rotulo)}</option>`).join('');
        return `<div class="rln-relatorio-item"><b title="${escaparHtml(detalhe)}">NF ${escaparHtml(crfNumeroRelatorio(item))} · ${escaparHtml(item.comprador || 'sem comprador')}</b>`
          + crfCampoCompradorFaltante(item)
          + `<select data-rln-tipo="${escaparHtml(item.nfKey)}">${opcoes}</select>`
          + `<button type="button" title="Retirar somente deste relatório" data-rln-excluir="${escaparHtml(item.nfKey)}">×</button></div>`;
      }).join('') || '<small>Nenhuma divergência deste comprador.</small>';
      if (containerItens.dataset.rlnAssinatura !== html) {
        containerItens.innerHTML = html;
        containerItens.dataset.rlnAssinatura = html;
      }
    }
    const preview = painel.querySelector('[data-rln="relatorio-preview"]');
    const texto = textoRelatorioWhatsApp(comprador, visao);
    if (preview && preview.value !== texto) preview.value = texto;
    const botaoCopiar = painel.querySelector('[data-rln="relatorio-copiar"]');
    const botaoLimpar = painel.querySelector('[data-rln="relatorio-limpar"]');
    if (botaoCopiar) botaoCopiar.disabled = !texto;
    if (botaoLimpar) botaoLimpar.disabled = !registros.length;
  }

  function atualizarPainel(estado = lerEstado()) {
    if (!painel) return;
    const atual = notaAtual(estado);
    const feitas = estado.fila.filter((nota) =>
      [
        'concluida',
        'abortada',
        'ignorada',
        'adiada_tecnica',
        'consultada',
        'nao_encontrada',
        'erro_consulta',
        'nao_confirmada',
      ].includes(nota.status)
    ).length;

    const concluidas =
      estado.fila.filter(
        (nota) => nota.status === 'concluida'
      ).length;

    const abortadas =
      estado.fila.filter(
        (nota) => nota.status === 'abortada'
      ).length;

    const ignoradas =
      estado.fila.filter(
        (nota) => nota.status === 'ignorada'
      ).length;

    const adiadasTecnicas = estado.fila.filter(nota => nota.status === 'adiada_tecnica').length;

    const consultadas =
      estado.fila.filter(
        (nota) => nota.status === 'consultada'
      ).length;

    const naoEncontradas =
      estado.fila.filter(
        (nota) => nota.status === 'nao_encontrada'
      ).length;

    const errosConsulta =
      estado.fila.filter(
        (nota) => nota.status === 'erro_consulta'
      ).length;
    const semConfirmacao = estado.fila.filter((nota) => nota.status === 'nao_confirmada').length;
    const totalVerificadas = totalMemoriasVerificadas();
    const totalVerificadasNf = lerNotasVerificadas().size;
    const totalMemoriaJson = totalVerificadas - totalVerificadasNf;
    const status = statusVisual(estado);
    const definirTexto = (seletor, valor) => {
      const elemento = painel.querySelector(seletor);
      const texto = String(valor ?? '');
      if (elemento && elemento.textContent !== texto) elemento.textContent = texto;
      return elemento;
    };

    definirTexto('[data-rln="status"]', status.texto);
    painel.querySelector('[data-rln="status"]').className = `rln-status ${status.classe}`;
    definirTexto('[data-rln="etapa"]', estado.etapa.replaceAll('_', ' '));
    definirTexto('[data-rln="contador"]', `${feitas}/${estado.fila.length}`);
    definirTexto('[data-rln="nota"]', atual
      ? `${atual.nota || numeroNfDaChaveAcesso(atual.chaveAcesso) || `nfKey ${atual.nfKey}`}`
        + ` · ${atual.comprador || atual.fornecedorOrigem || 'aguardando pesquisa'}`
      : 'Nenhuma nota pendente');
    definirTexto('[data-rln="mensagem"]', estado.mensagem);
    definirTexto(
      '[data-rln="resumo"]',
      estado.modoExecucao === 'consulta'
        ? `Consultadas ${consultadas} · Não encontradas ${naoEncontradas} · Erros ${errosConsulta} · Verificadas ${totalVerificadas}`
        : `OK ${concluidas} · Puladas ${ignoradas + adiadasTecnicas} (téc. ${adiadasTecnicas}) · Abortadas ${abortadas} · Sem confirmação ${semConfirmacao} · Verificadas NF ${totalVerificadasNf} · JSON ${totalMemoriaJson}`
    );

    const botaoPausa = painel.querySelector('[data-rln="pausar"]');
    const textoPausa = estado.pausado ? 'Retomar' : 'Pausar';
    if (botaoPausa.textContent !== textoPausa) botaoPausa.textContent = textoPausa;
    botaoPausa.disabled = !atual
      || estado.etapa === 'fila_concluida';
    const botaoIniciar =
      painel.querySelector('[data-rln="iniciar"]');

    const textoIniciar = estado.modoExecucao === 'consulta' ? 'Iniciar consultas' : 'Iniciar fila';
    if (botaoIniciar.textContent !== textoIniciar) botaoIniciar.textContent = textoIniciar;

    botaoIniciar.disabled =
      paginaAtual() !== 'consulta'
      || !estado.fila.length
      || estado.etapa === 'fila_concluida'
      || (estado.executando && !estado.pausado);
    painel.querySelector('[data-rln="mapear"]').disabled = paginaAtual() !== 'consulta' || (estado.executando && estado.indiceAtual < estado.fila.length);

    const filaAtiva = estado.executando && estado.indiceAtual < estado.fila.length;
    const botaoColarJson = painel.querySelector('[data-rln="colar-json"]');
    const botaoImportarJson = painel.querySelector('[data-rln="importar-json"]');
    const campoJson = painel.querySelector('[data-rln="json-fila"]');
    const modoJson = painel.querySelector('[data-rln="modo-json"]');

    if (botaoColarJson) botaoColarJson.disabled = paginaAtual() !== 'consulta' || filaAtiva;
    if (botaoImportarJson) botaoImportarJson.disabled = paginaAtual() !== 'consulta' || filaAtiva;
    if (campoJson) campoJson.disabled = paginaAtual() !== 'consulta' || filaAtiva;
    if (modoJson) {
      modoJson.disabled = paginaAtual() !== 'consulta' || filaAtiva;

      if (
        estado.modoFila === 'chaves_json' &&
        modoJson.value !== estado.modoExecucao
      ) {
        modoJson.value = estado.modoExecucao;
      }
    }

    const botaoRecuperar = painel.querySelector('[data-rln="recuperar-verificadas"]');
    if (botaoRecuperar) botaoRecuperar.disabled = paginaAtual() !== 'consulta' || filaAtiva;
    const botaoLimparVerificadas = painel.querySelector('[data-rln="limpar-verificadas"]');
    if (botaoLimparVerificadas) {
      botaoLimparVerificadas.disabled = totalVerificadas === 0
        || (estado.executando && estado.indiceAtual < estado.fila.length);
      botaoLimparVerificadas.title = totalVerificadas
        ? `${totalVerificadas} registros de memória (NF/JSON lançamento/JSON consulta), não necessariamente recebimentos`
        : 'Nenhuma nota verificada gravada';
    }
    painel.querySelector('[data-rln="abortar"]').disabled = !atual;
    painel.querySelector('[data-rln="concluir"]').disabled = !atual;
    const ajustes = lerAjustes();
    painel.querySelector('[data-rln="auto-aprovar"]').checked = ajustes.autoAprovacaoDivergencias;
    painel.querySelector('[data-rln="auto-abortar"]').checked = ajustes.autoAbortar;
    painel.querySelector('[data-rln="pedidos-antigos"]').value = ajustes.modoPedidosCRF;
    const pularTecnica = painel.querySelector('[data-rln="pular-tecnica"]');
    pularTecnica.checked = podeAdiarFalhaTecnicaPedidos(ajustes);
    pularTecnica.disabled = !ajustes.autoAbortar;
    pularTecnica.title = ajustes.autoAbortar ? 'Adiar falhas técnicas reconhecidas sem registrar divergência; pausas de segurança permanecem.' : 'AutoAbortar desligado: nenhum adiamento técnico automático.';
    const lista = painel.querySelector('[data-rln="lista"]');
    const htmlLista = estado.fila.map((nota, indice) => {
      const atualClasse = indice === estado.indiceAtual ? ' atual' : '';
      return `<div class="rln-item ${escaparHtml(nota.status)}${atualClasse}">`
        + `<b>${indice + 1}. ${escaparHtml(nota.nota || nota.nfKey)}</b>`
        + `<span>${escaparHtml(nota.comprador || nota.fornecedorOrigem || nota.chaveAcesso || '')}</span>`
        + `<small>${escaparHtml(nota.status.replaceAll('_', ' '))}</small>`
        + '</div>';
    }).join('') || '<div class="rln-vazio">Nenhuma nota mapeada.</div>';
    if (lista.dataset.rlnAssinatura !== htmlLista) { lista.innerHTML = htmlLista; lista.dataset.rlnAssinatura = htmlLista; }

    atualizarFiltrosERelatorio();

    const historico = painel.querySelector('[data-rln="historico"]');
    const htmlHistorico = estado.historico.slice(-6).reverse().map((item) => (
      `<div class="${escaparHtml(item.tipo)}"><time>${escaparHtml(item.hora)}</time><span>${escaparHtml(item.mensagem)}</span></div>`
    )).join('') || '<small>Sem atividade.</small>';
    if (historico.dataset.rlnAssinatura !== htmlHistorico) { historico.innerHTML = htmlHistorico; historico.dataset.rlnAssinatura = htmlHistorico; }
  }

  // Diagnóstico local: mascara chaves de acesso e CPFs/CNPJs em formato numérico.
  // Pode conter nomes/textos operacionais; revise antes de compartilhar.
  // Só copia após clique do operador; não transmite informação alguma.
  async function copiarDiagnosticoDaFila() {
    const estado = lerEstado();
    const linhas = [
      `Robô ${VERSAO} | ${new Date().toISOString()}`,
      `Modo=${estado.modoFila}/${estado.modoExecucao} | etapa=${estado.etapa}`,
      `indice=${estado.indiceAtual + 1}/${estado.fila.length} | pausado=${estado.pausado} | executando=${estado.executando}`,
      `AutoAbortar=${lerAjustes().autoAbortar} | Pular f. téc. (salvo)=${lerAjustes().pularFalhasPesquisaPedidos} | Pular efetivo=${podeAdiarFalhaTecnicaPedidos()}`,
      `Pagina=${paginaAtual()} | Controlador atual=${estado.controladorId === ABA_ID} | Popup rastreado=${!!janelaNota} | Etapa adiável=${etapaTecnicaAdiavel(estado.etapa)}`,
      `Mensagem atual: ${estado.mensagem || ''}`,
      'RESULTADOS DA FILA:',
    ];
    estado.fila.forEach((nota, indice) => {
      if (['abortada', 'nao_confirmada', 'ignorada', 'adiada_tecnica', 'concluida'].includes(nota.status)) {
        linhas.push(`${indice + 1}. nfKey=${somenteNumeros(nota.nfKey) || 'não definido'} | ${nota.status} | ${nota.detalheStatus || ''}`);
      }
    });
    linhas.push('HISTÓRICO RECENTE:');
    estado.historico.slice(-20).forEach(item => linhas.push(`${item.hora} [${item.tipo}] ${item.etapa}: ${item.mensagem}`));
    const diagnostico = linhas.join('\n')
      .replace(/\b\d{44}\b/g, '[CHAVE-OCULTA]')
      .replace(/\b\d{11,14}\b/g, '[DOCUMENTO-OCULTO]');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('API de cópia indisponível');
      await navigator.clipboard.writeText(diagnostico);
      registrar('Diagnóstico copiado para a área de transferência (sem chaves de 44 dígitos).', 'info');
    } catch (erro) {
      alertaDoRobo('Não consegui copiar automaticamente. Use Atividade recente ou o Console. ' + normalizarTexto(erro?.message || erro));
    }
  }

  function montarPainel() {
    if (document.querySelector('#rln-painel')) return;
    // Cada documento abre recolhido, independentemente do estado visual anterior.
    const ajustes = { ...lerAjustes(), minimizado: true };
    const raiz = document.createElement('section');
    raiz.id = 'rln-painel';
    raiz.classList.toggle('minimizado', ajustes.minimizado);
    raiz.innerHTML = `
      <header>
        <div class="rln-titulo">
          <span class="rln-marca">▶</span>
          <div><strong>Robô Lançador</strong><small>Bluesoft · v${VERSAO}</small></div>
        </div>
        <button type="button" data-rln="minimizar" title="${ajustes.minimizado ? 'Expandir' : 'Minimizar'}">${ajustes.minimizado ? '+' : '—'}</button>
      </header>
      <div class="rln-corpo">
        <div class="rln-topo">
          <span data-rln="status" class="rln-status parado">Parado</span>
          <span data-rln="etapa" class="rln-etapa">sem fila</span>
          <b>Fila <span data-rln="contador">0/0</span></b>
        </div>
        <strong class="rln-nota" data-rln="nota">Nenhuma nota pendente</strong>
        <p class="rln-mensagem" data-rln="mensagem">Clique em “Mapear”.</p>
        <details class="rln-compradores">
          <summary data-rln="compradores-resumo">👥 Compradores para lançar — todos</summary>
          <div class="rln-compradores-corpo">
            <small>Escolha os compradores ANTES de mapear ou iniciar. Na fila JSON o filtro é aplicado quando o comprador for identificado. Somente consultar não é filtrado.</small>
            <div class="rln-acoes">
              <button type="button" data-rln="compradores-todos">Selecionar todos</button>
              <button type="button" data-rln="compradores-nenhum">Desmarcar todos</button>
            </div>
            <div class="rln-compradores-lista" data-rln="compradores-lista"></div>
            <details style="margin-top:8px"><summary>Ignorar compradores permanentemente</summary>
              <small>Uma NF mista entra se tiver outro comprador ativo, permitido e selecionado. Todos não desfaz as exclusões.</small>
              <div class="rln-compradores-lista" data-rln="compradores-ignorados"></div>
            </details>
          </div>
        </details>
        <!-- FILA JSON DE CHAVES — CTRL + F: FILA JSON DE CHAVES -->
        <details class="rln-json">
          <summary>📋 Fila JSON de chaves do InfraDesk</summary>
          <div class="rln-json-corpo">
            <div class="rln-modo-json">
              <label for="rln-modo-json">Modo do JSON</label>
              <select id="rln-modo-json" data-rln="modo-json">
                <option value="consulta" selected>🔎 Somente consultar — NÃO lançar</option>
                <option value="lancar">🚚 Consultar e lançar</option>
              </select>
            </div>
            <textarea data-rln="json-fila" spellcheck="false" placeholder="Cole aqui o JSON gerado no InfraDesk..."></textarea>
            <div class="rln-json-acoes">
              <button type="button" data-rln="colar-json">📋 Colar JSON e carregar</button>
              <button type="button" class="primario" data-rln="importar-json">Carregar JSON digitado</button>
            </div>
            <small>Somente consultar: achou a NF → espera 1s → próxima. Não achou → espera no máximo 5s → próxima. Firebase grava em segundo plano; nenhum recebimento é aberto.</small>
          </div>
        </details>

        <div class="rln-opcoes-auto" aria-label="Opções automáticas">
          <label class="rln-opcao-auto" title="AutoAprovar: utiliza as regras da extensão para aprovar divergências">
            <input data-rln="auto-aprovar" type="checkbox" ${ajustes.autoAprovacaoDivergencias ? 'checked' : ''}>
            <span>AutoAprovar</span>
          </label>
          <label class="rln-opcao-auto" title="AutoAbortar: ligado segue para próxima em falhas; desligado pausa na nota e mantém a janela aberta">
            <input data-rln="auto-abortar" type="checkbox" ${ajustes.autoAbortar ? 'checked' : ''}>
            <span>AutoAbortar</span>
          </label>
          <label class="rln-opcao-auto rln-opcao-ordem-pedidos" title="Melhor: cobertura e preço; antigo/novo: ordem cronológica.">
            <span>Pedidos</span><select data-rln="pedidos-antigos"><option value="melhor">Melhor</option><option value="antigo">+ antigo</option><option value="novo">+ novo</option></select>
          </label>
          <label class="rln-opcao-auto rln-opcao-pular-tecnica" title="Adia falhas técnicas reconhecidas (pedidos, extensões, leitura e varredura encerrada), sem divergência nem memória. Só funciona com AutoAbortar ligado. Mantém pausas manuais e de segurança, inclusive operações finais sem confirmação.">
            <input data-rln="pular-tecnica" type="checkbox" ${podeAdiarFalhaTecnicaPedidos(ajustes) ? 'checked' : ''} ${!ajustes.autoAbortar ? 'disabled' : ''}>
            <span>Pular f. téc.</span>
          </label>
        </div>
        <div class="rln-acoes principais">
          <button type="button" data-rln="mapear">Mapear</button>
          <button type="button" class="primario" data-rln="iniciar">Iniciar fila</button>
          <button type="button" data-rln="pausar">Pausar</button>
        </div>
        <div class="rln-acoes">
          <button type="button" class="perigo" data-rln="abortar">Abortar atual → próxima</button>
          <button type="button" class="sucesso" data-rln="concluir">Concluí manualmente → próxima</button>
        </div>
        <div class="rln-acoes secundarias">
          <button type="button" data-rln="html">Baixar HTML desta tela</button>
          <button type="button" data-rln="reiniciar">Limpar controle</button>
          <button type="button" data-rln="limpar-verificadas">Limpar verificadas</button>
          <button type="button" data-rln="diagnostico">Copiar diagnóstico</button>
        </div>
        <details class="rln-relatorio">
          <summary>📲 Divergências para WhatsApp (<span data-rln="divergencias-total">0</span>)</summary>
          <div class="rln-relatorio-corpo">
            <label>Relatório do comprador</label>
            <select data-rln="relatorio-comprador"><option value="__todos__">Todos (separados por comprador)</option></select>
            <small>Itens sem pedido com comprador incerto ficam em “Todos”. Alterar o tipo ou excluir afeta a NF inteira.</small>
            <div data-rln="relatorio-itens" class="rln-relatorio-itens"></div>
            <textarea data-rln="relatorio-preview" readonly placeholder="As divergências aparecerão aqui..."></textarea>
            <div class="rln-acoes">
              <button type="button" class="primario" data-rln="relatorio-copiar">Copiar para WhatsApp</button>
              <button type="button" data-rln="recuperar-verificadas" title="Recuperar verificadas de um período pelo relatório, com confirmação">Recuperar verificadas</button>
              <button type="button" data-rln="relatorio-limpar">Limpar relatório</button>
            </div>
          </div>
        </details>
        <div class="rln-resumo" data-rln="resumo">OK 0 · Abortadas 0</div>
        <div class="rln-lista" data-rln="lista"></div>
        <details>
          <summary>Atividade recente</summary>
          <div class="rln-historico" data-rln="historico"></div>
        </details>
      </div>
    `;

    const estilo = document.createElement('style');
    estilo.id = 'rln-estilos';
    estilo.textContent = `
      #rln-painel {
        position: fixed;
        right: ${AJUSTES_VISUAIS_RAPIDOS.distanciaDireita}px;
        bottom: ${AJUSTES_VISUAIS_RAPIDOS.distanciaInferior}px;
        z-index: 2147483646;
        display: flex;
        flex-direction: column;
        width: ${AJUSTES_VISUAIS_RAPIDOS.larguraPainel}px;
        max-width: calc(100vw - 24px);
        max-height: calc(100vh - 96px);
        overflow: hidden;
        border: 1px solid #cad5e2;
        border-radius: 13px;
        background: #f8fafc;
        color: #172331;
        box-shadow: 0 18px 48px rgba(15, 30, 48, .28);
        font: 12px/1.4 Arial, sans-serif;
      }
      #rln-painel * { box-sizing: border-box; }
      #rln-painel > header {
        display: flex;
        flex: 0 0 auto;
        align-items: center;
        justify-content: space-between;
        min-height: 48px;
        padding: 8px 10px;
        background: #17283a;
        color: #fff;
      }
      #rln-painel .rln-titulo { display: flex; align-items: center; gap: 8px; min-width: 0; }
      #rln-painel .rln-titulo strong, #rln-painel .rln-titulo small { display: block; }
      #rln-painel .rln-titulo small { color: #9fb2c7; font-size: 9px; }
      #rln-painel .rln-marca {
        display: grid;
        width: 28px;
        height: 28px;
        place-items: center;
        border-radius: 8px;
        background: #2563eb;
        font-size: 12px;
      }
      #rln-painel button {
        border: 1px solid #cbd5e1;
        border-radius: 7px;
        background: #fff;
        color: #243446;
        padding: 6px 8px;
        font-weight: 700;
        cursor: pointer;
      }
      #rln-painel button:hover { filter: brightness(.97); }
      #rln-painel button:disabled { opacity: .42; cursor: not-allowed; }
      #rln-painel > header button {
        width: 28px;
        height: 28px;
        border: 0;
        background: rgba(255, 255, 255, .13);
        color: #fff;
        padding: 0;
      }
      #rln-painel .rln-corpo { min-height: 0; overflow-y: auto; padding: 10px; }
      #rln-painel .rln-topo { display: flex; align-items: center; gap: 7px; font-size: 9px; }
      #rln-painel .rln-status { padding: 3px 7px; border-radius: 99px; background: #edf1f6; font-weight: 800; text-transform: uppercase; }
      #rln-painel .rln-status.executando { background: #dcfce7; color: #08734f; }
      #rln-painel .rln-status.pausado { background: #fef3c7; color: #895900; }
      #rln-painel .rln-status.concluido { background: #dbeafe; color: #1d4ed8; }
      #rln-painel .rln-etapa { min-width: 0; flex: 1; overflow: hidden; color: #64748b; text-overflow: ellipsis; white-space: nowrap; }
      #rln-painel .rln-nota { display: block; margin-top: 9px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      #rln-painel .rln-mensagem { min-height: 32px; margin: 4px 0 8px; color: #617083; font-size: 10px; }

      /* FILA JSON DE CHAVES — CTRL + F: FILA JSON DE CHAVES */
      #rln-painel .rln-json {
        margin: 0 0 8px;
        border: 1px solid #bfdbfe;
        border-radius: 8px;
        background: #eff6ff;
      }
      #rln-painel .rln-json > summary {
        margin: 0;
        padding: 7px 8px;
        color: #1e4f8f;
        font-size: 10px;
        font-weight: 800;
        cursor: pointer;
      }
      #rln-painel .rln-json-corpo { padding: 0 8px 8px; }
      #rln-painel .rln-modo-json {
        display:grid;
        grid-template-columns:78px 1fr;
        align-items:center;
        gap:7px;
        margin-bottom:7px;
      }
      #rln-painel .rln-modo-json label {
        color:#1e4f8f;
        font-size:9px;
        font-weight:800;
      }
      #rln-painel .rln-modo-json select {
        min-width:0;
        padding:5px 6px;
        border:1px solid #bfdbfe;
        border-radius:6px;
        background:#fff;
        color:#1e3a5f;
        font-size:9px;
        font-weight:700;
      }
      #rln-painel .rln-json textarea {
        width: 100%;
        min-height: 82px;
        max-height: 180px;
        resize: vertical;
        padding: 7px;
        border: 1px solid #cbd5e1;
        border-radius: 7px;
        background: #fff;
        color: #172331;
        font: 9px/1.35 Consolas, monospace;
      }
      #rln-painel .rln-json-acoes { display: flex; gap: 5px; margin-top: 5px; }
      #rln-painel .rln-json-acoes button { flex: 1; padding: 6px 5px; font-size: 9px; }
      #rln-painel .rln-json-corpo > small { display: block; margin-top: 5px; color: #64748b; font-size: 8px; }

      #rln-painel .rln-compradores, #rln-painel .rln-relatorio {
        border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; margin: 7px 0;
      }
      #rln-painel .rln-compradores > summary, #rln-painel .rln-relatorio > summary {
        padding: 7px; color: #1e4f8f; font-weight: 800; font-size: 10px;
      }
      #rln-painel .rln-compradores-corpo, #rln-painel .rln-relatorio-corpo { padding: 0 7px 8px; }
      #rln-painel .rln-compradores-corpo small, #rln-painel .rln-relatorio-corpo small {
        display: block; color: #64748b; font-size: 9px; margin: 3px 0 6px;
      }
      #rln-painel .rln-compradores-lista { max-height: 145px; overflow-y: auto; margin-top: 6px; }
      #rln-painel .rln-compradores-lista label { display: flex; align-items: center; gap: 6px;
        font-size: 10px; padding: 4px 3px; border-bottom: 1px solid #edf1f5; cursor: pointer; }
      #rln-painel .rln-compradores-lista input { margin: 0; }
      #rln-painel .rln-relatorio-corpo > label { display: block; font-size: 10px; font-weight: 700; margin-bottom: 3px; }
      #rln-painel .rln-relatorio select, #rln-painel .rln-relatorio textarea {
        width: 100%; background: #fff; border: 1px solid #cbd5e1; color: #172331;
        border-radius: 6px; padding: 6px; font: 10px/1.35 Arial, sans-serif;
      }
      #rln-painel .rln-relatorio textarea { min-height: 105px; resize: vertical; white-space: pre-wrap; }
      #rln-painel .rln-relatorio-itens { max-height: 155px; overflow-y: auto; }
      #rln-painel .rln-relatorio-item { display: grid; grid-template-columns: 1fr 24px;
        gap: 4px; border-bottom: 1px solid #edf1f5; padding: 4px 0; }
      #rln-painel .rln-relatorio-item b { grid-column: 1 / -1; font-size: 10px; }
      #rln-painel .rln-relatorio-item select { font-size: 9px; }
      #rln-painel .rln-relatorio-item button { font-size: 10px; padding: 0; }
      #rln-painel .rln-opcoes-auto { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 6px; margin: 0 0 7px; }
      #rln-painel .rln-opcao-auto { display: flex; min-width: 0; align-items: center; justify-content: center; gap: 6px; padding: 6px 5px; border: 1px solid #bfdbfe; border-radius: 7px; background: #eff6ff; cursor: pointer; white-space: nowrap; }
      #rln-painel .rln-opcao-pular-tecnica { background: #fff7ed; border-color: #fed7aa; }
      #rln-painel .rln-opcao-pular-tecnica span { color: #9a3412; }
      #rln-painel .rln-opcao-auto input { margin: 0; flex: 0 0 auto; }
      #rln-painel .rln-opcao-auto span { font-size: 10px; font-weight: 800; color: #1e4f8f; }
      #rln-painel .rln-acoes { display: flex; gap: 5px; margin-top: 5px; }
      #rln-painel .rln-acoes button { flex: 1; padding: 6px 5px; font-size: 10px; }
      #rln-painel button.primario { border-color: #2563eb; background: #2563eb; color: #fff; }
      #rln-painel button.perigo { border-color: #fecaca; background: #fff1f2; color: #a51d2d; }
      #rln-painel button.sucesso { border-color: #bbf7d0; background: #f0fdf4; color: #08734f; }
      #rln-painel .secundarias { flex-wrap: wrap; }
      #rln-painel .secundarias button { flex: 1 1 30%; padding: 5px; font-size: 9px; }
      #rln-painel .rln-resumo { margin-top: 7px; color: #64748b; font-size: 9px; }
      #rln-painel .rln-lista { max-height: 116px; overflow-y: auto; margin-top: 5px; border: 1px solid #e2e8f0; border-radius: 7px; background: #fff; }
      #rln-painel .rln-item { display: grid; grid-template-columns: 1fr auto; gap: 1px 7px; padding: 5px 7px; border-bottom: 1px solid #edf1f5; font-size: 9px; }
      #rln-painel .rln-item:last-child { border-bottom: 0; }
      #rln-painel .rln-item b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      #rln-painel .rln-item span { grid-column: 1; color: #64748b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      #rln-painel .rln-item small { grid-column: 2; grid-row: 1 / 3; align-self: center; color: #64748b; }
      #rln-painel .rln-item.atual { background: #eff6ff; box-shadow: inset 3px 0 #2563eb; }
      #rln-painel .rln-item.concluida { background: #f0fdf4; }
      #rln-painel .rln-item.abortada, #rln-painel .rln-item.nao_confirmada { background: #fff1f2; }
      #rln-painel .rln-item.ignorada { background: #f8fafc; }
      #rln-painel .rln-item.adiada_tecnica { background: #fff7ed; }
      #rln-painel .rln-vazio { padding: 7px; color: #64748b; font-size: 9px; }
      #rln-painel details { margin-top: 7px; }
      #rln-painel summary { color: #64748b; font-size: 9px; cursor: pointer; }
      #rln-painel .rln-historico { max-height: 90px; overflow-y: auto; margin-top: 4px; }
      #rln-painel .rln-historico > div { display: grid; grid-template-columns: 52px 1fr; gap: 5px; padding: 3px 0; border-bottom: 1px solid #edf1f5; font-size: 9px; }
      #rln-painel .rln-historico time { color: #94a3b8; }
      #rln-painel .rln-historico .erro span { color: #a51d2d; }
      #rln-painel .rln-historico .sucesso span { color: #08734f; }
      #rln-painel.minimizado {
        right: ${AJUSTES_VISUAIS_RAPIDOS.distanciaDireita}px;
        bottom: ${AJUSTES_VISUAIS_RAPIDOS.distanciaInferior}px;
        width: ${AJUSTES_VISUAIS_RAPIDOS.tamanhoMinimizado}px;
        max-width: ${AJUSTES_VISUAIS_RAPIDOS.tamanhoMinimizado}px;
        height: ${AJUSTES_VISUAIS_RAPIDOS.tamanhoMinimizado}px;
        max-height: ${AJUSTES_VISUAIS_RAPIDOS.tamanhoMinimizado}px;
        border-radius: 999px;
      }
      #rln-painel.minimizado > header { min-height: 0; width: 100%; height: 100%; padding: 0; justify-content: center; background: transparent; }
      #rln-painel.minimizado .rln-titulo, #rln-painel.minimizado .rln-corpo { display: none; }
      #rln-painel.minimizado > header button { width: 100%; height: 100%; border-radius: 999px; background: #2563eb; font-size: 12px; }
      tr.rln-mapeada > td { background: rgba(37, 99, 235, .06) !important; }
      tr.rln-atual > td { background: rgba(245, 158, 11, .12) !important; box-shadow: inset 0 2px #f59e0b, inset 0 -2px #f59e0b; }
      tr.rln-concluida > td { background: rgba(22, 163, 74, .10) !important; }
      tr.rln-abortada > td { background: rgba(220, 38, 38, .09) !important; }
      tr.rln-ignorada > td { background: rgba(100, 116, 139, .07) !important; }
      tr.rln-verificada > td { background: rgba(100, 116, 139, .055) !important; opacity: .78; }
      #rln-painel .rln-item.consultada { border-left:3px solid #16a34a; }
      #rln-painel .rln-item.nao_encontrada { border-left:3px solid #64748b; }
      #rln-painel .rln-item.erro_consulta { border-left:3px solid #dc2626; }
    `;

    document.documentElement.appendChild(estilo);
    document.body.appendChild(raiz);
    painel = raiz;

    raiz.querySelector('[data-rln="minimizar"]').addEventListener('click', (evento) => {
      const minimizado = raiz.classList.toggle('minimizado');
      evento.currentTarget.textContent = minimizado ? '+' : '—';
      evento.currentTarget.title = minimizado ? 'Expandir' : 'Minimizar';
      salvarAjustes({ minimizado });
    });
    raiz.querySelector('[data-rln="compradores-todos"]').addEventListener('click', () => {
      salvarSelecaoCompradores({ modo: 'todos', nomes: [] });
    });
    raiz.querySelector('[data-rln="compradores-nenhum"]').addEventListener('click', () => {
      salvarSelecaoCompradores({ modo: 'selecionados', nomes: [] });
    });
    raiz.querySelector('[data-rln="compradores-lista"]').addEventListener('change', evento => {
      const alvo = evento.target.closest('[data-rln-comprador]');
      if (!alvo) return;
      if (lerEstado().executando && lerEstado().indiceAtual < lerEstado().fila.length) return;
      mudarSelecaoComprador(alvo.getAttribute('data-rln-comprador') || '', alvo.checked);
    });
    raiz.querySelector('[data-rln="compradores-ignorados"]').addEventListener('change', evento => {
      const alvo = evento.target.closest('[data-rln-ignorado]');
      if (!alvo || (lerEstado().executando && lerEstado().indiceAtual < lerEstado().fila.length)) return;
      mudarIgnoradoCrf(alvo.getAttribute('data-rln-ignorado'), alvo.checked);
    });
    raiz.querySelector('.rln-relatorio').addEventListener('toggle', atualizarFiltrosERelatorio);
    raiz.querySelector('[data-rln="relatorio-comprador"]').addEventListener('change', () => atualizarPainel());
    raiz.querySelector('[data-rln="relatorio-itens"]').addEventListener('change', evento => {
      const faltante = evento.target.closest('[data-rln-faltante]');
      if (faltante) return crfEscolherCompradorFaltante(faltante);
      const alvo = evento.target.closest('[data-rln-tipo]');
      if (alvo?.value) alterarTipoDivergencia(alvo.getAttribute('data-rln-tipo'), alvo.value);
    });
    raiz.querySelector('[data-rln="relatorio-itens"]').addEventListener('click', evento => {
      const alvo = evento.target.closest('[data-rln-excluir]');
      if (alvo) excluirDivergencia(alvo.getAttribute('data-rln-excluir'));
    });
    raiz.querySelector('[data-rln="relatorio-copiar"]').addEventListener('click', copiarRelatorioWhatsApp);
    raiz.querySelector('[data-rln="relatorio-limpar"]').addEventListener('click', limparRelatorioDivergencias);
    raiz.querySelector('[data-rln="mapear"]').addEventListener('click', mapearFila);

    raiz.querySelector('[data-rln="modo-json"]').addEventListener('change', (evento) => {
      const estado = lerEstado();

      if (
        estado.executando &&
        estado.indiceAtual < estado.fila.length
      ) {
        evento.target.value = estado.modoExecucao;
        return;
      }

      const modo =
        evento.target.value === 'lancar'
          ? 'lancar'
          : 'consulta';

      if (
        estado.modoFila === 'chaves_json' &&
        estado.fila.length
      ) {
        salvarEstado({
          ...estado,
          modoExecucao: modo,
          mensagem:
            modo === 'consulta'
              ? 'Modo alterado para SOMENTE CONSULTA. Nenhuma NF será aberta.'
              : 'Modo alterado para CONSULTAR E LANÇAR.',
        });
      }
    });

    raiz.querySelector('[data-rln="colar-json"]').addEventListener('click', colarECarregarFilaJson);
    raiz.querySelector('[data-rln="importar-json"]').addEventListener('click', () => {
      carregarFilaJsonDeChaves(raiz.querySelector('[data-rln="json-fila"]')?.value || '');
    });
    raiz.querySelector('[data-rln="iniciar"]').addEventListener('click', iniciarFila);
    raiz.querySelector('[data-rln="pausar"]').addEventListener('click', alternarPausa);
    raiz.querySelector('[data-rln="abortar"]').addEventListener('click', abortarAtualManualmente);
    raiz.querySelector('[data-rln="concluir"]').addEventListener('click', concluirAtualManualmente);
    raiz.querySelector('[data-rln="html"]').addEventListener('click', baixarHtmlDaTela);
    raiz.querySelector('[data-rln="reiniciar"]').addEventListener('click', reiniciarControle);
    raiz.querySelector('[data-rln="limpar-verificadas"]').addEventListener('click', limparNotasVerificadas);
    raiz.querySelector('[data-rln="recuperar-verificadas"]').addEventListener('click', recuperarVerificadasDoRelatorio);
    raiz.querySelector('[data-rln="diagnostico"]').addEventListener('click', copiarDiagnosticoDaFila);
    raiz.querySelector('[data-rln="auto-aprovar"]').addEventListener('change', (evento) => {
      salvarAjustes({ autoAprovacaoDivergencias: evento.target.checked });
      registrar(evento.target.checked
        ? 'AutoAprovar ativado (preferência salva).'
        : 'AutoAprovar desativado (preferência salva).', 'info');
    });
    raiz.querySelector('[data-rln="pedidos-antigos"]').addEventListener('change', (evento) => {
      const modo=evento.target.value;
      salvarAjustes({modoPedidosCRF:modo,priorizarPedidosAntigos:modo!=='novo'});
      registrar(`Pedidos: ${modo} (próxima pesquisa).`,'info');
    });
    raiz.querySelector('[data-rln="pular-tecnica"]').addEventListener('change', (evento) => {
      if (!lerAjustes().autoAbortar) { atualizarPainel(); return; }
      salvarAjustes({ pularFalhasPesquisaPedidos: evento.target.checked });
      registrar(evento.target.checked
        ? 'Pular falha técnica ativado: adia falhas reconhecidas sem divergência nem memória; preferência salva.'
        : 'Pular falha técnica desativado: preserva a pausa para inspeção; preferência salva.', 'info');
      monitorar();
    });
    raiz.querySelector('[data-rln="auto-abortar"]').addEventListener('change', (evento) => {
      salvarAjustes({ autoAbortar: evento.target.checked });
      registrar(evento.target.checked
        ? 'AutoAbortar ativado: erros automáticos podem seguir para a próxima nota; preferência salva.'
        : 'AutoAbortar desativado: erros e falhas técnicas de pedidos pausam a nota e preservam a janela; preferência salva.', 'info');
      atualizarPainel();
      monitorar();
    });
    atualizarPainel();
    atualizarMarcacoesDaGrade();
  }

  // Uma fila pausada pela trava antiga permanece pausada até o usuário clicar em Retomar.
  // A pausa automática por sequência foi REMOVIDA; nenhum contador é reiniciado.
  function normalizarMensagemDePausaLegada() {
    if (paginaAtual() !== 'consulta') return;
    const estado = lerEstado();
    if (!estado.pausado || !/PAUSA DE SEGURANÇA.*(?:três notas|3 falhas|NA ATUALIZAÇÃO)/i.test(estado.mensagem)) return;
    salvarEstado({ ...estado,
      etapa: 'pausa_removida_versao_antiga',
      etapaAntesPausa: 'proxima_nota',
      mensagem: 'A trava de três abortos foi removida na v0.5.11. A fila continua pausada; clique em Retomar quando desejar.',
    });
  }

  function iniciarRobo() {
    // Use Ctrl + F e procure por: INICIAR SOMENTE NA CONSULTA OU JANELA
    if (!deveExecutarRoboNestaPagina()) return;

    instalarInterceptadorDeAlertas();
    memorizarIdentidadeConfirmadaDestaPagina();
    migrarVerificadasDaFilaAtual();
    migrarChavesJsonDaFilaAnterior();
    migrarRelatorioDivergenciasLegado();
    normalizarMensagemDePausaLegada();
    reassumirControleAposRecarregar();
    montarPainel();

    // STATUS MANUAL FIREBASE
    instalarCapturaStatusManualFirebase();

    // Se outra aba acabou de clicar em Salvar, a consulta principal também
    // pode concluir a sincronização pendente.
    const pendenteInicial = lerStatusFirebasePendente();
    if (pendenteInicial) {
      agendarProcessamentoStatusFirebasePendente(
        Math.max(0, pendenteInicial.confirmarDepoisDe - Date.now()) + 50,
      );
    }

    window.addEventListener('storage', (evento) => {
      if ([CHAVE_ESTADO, CHAVE_AJUSTES, CHAVE_VERIFICADAS, CHAVE_JSON_CONSULTADAS, CHAVE_JSON_LANCADAS,
        CHAVE_CATALOGO_COMPRADORES, CHAVE_SELECAO_COMPRADORES, CHAVE_IGNORADOS_COMPRADORES, CHAVE_SETORES_CRF, CHAVE_RELATORIO_DIVERGENCIAS].includes(evento.key)) {
        atualizarPainel();
        atualizarMarcacoesDaGrade();
        if (evento.key === CHAVE_ESTADO || evento.key === CHAVE_AJUSTES) window.setTimeout(monitorar, 80);
      }

      if (evento.key === CHAVE_STATUS_FIREBASE_PENDENTE && evento.newValue) {
        const pendente = lerStatusFirebasePendente();
        if (pendente) {
          agendarProcessamentoStatusFirebasePendente(
            Math.max(0, pendente.confirmarDepoisDe - Date.now()) + 50,
          );
        }
      }
    });

    const observador = new MutationObserver((mudancas) => {
      const houveMudancaForaDoPainel = mudancas.some((mudanca) => {
        const alvo = mudanca.target instanceof Element
          ? mudanca.target
          : mudanca.target?.parentElement;
        return !painel || (alvo !== painel && !painel.contains(alvo));
      });
      if (!houveMudancaForaDoPainel) return;

      atualizarMarcacoesDaGrade();
      if (paginaAtual() === 'status_recebimento' || ehJanelaDoFluxo()) {
        window.setTimeout(monitorar, 150);
      }
    });
    observador.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-cln-comprador-renderizado'],
    });

    window.setInterval(monitorar, INTERVALO_MONITOR);
    window.setTimeout(monitorar, 250);
  }

  if (deveExecutarRoboNestaPagina()) {
    instalarInterceptadorDeAlertas();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciarRobo, { once: true });
  } else {
    iniciarRobo();
  }
})();

// @run-at       document-start
// @require      https://www.gstatic.com/firebasejs/10.12.5/firebase-app-compat.js
// @require      https://www.gstatic.com/firebasejs/10.12.5/firebase-auth-compat.js
// @require      https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore-compat.js
// @grant        none
// ==/UserScript==
// Robo_Lancador/Bluesoft_Robo_Lancador_v0.5.46.user.js

(function () {
  'use strict';

  /*
   * ETAPA 2
   *
   * 1. Mantém o mapeamento antigo das notas visíveis com comprador.
   * 2. Também aceita o JSON de chaves do InfraDesk e pesquisa uma chave por vez.
   * 3. No modo JSON "Consultar e lançar", aguarda até 6s pela NF e até 60s
   *    pela extensão do comprador. Se vier "pronto" sem nome, tolera mais 12s.
   *    "Somente consultar" continua rápido: 5s para achar, +1s após achar.
   * 4. Preserva a ordem da fila e abre somente uma janela de lançamento por vez.
   * 5. Reconhece cada tela pelo conteúdo, mesmo quando a URL não muda.
   * 6. Avança pelos dados básicos, frete, pedidos, itens e totais.
   * 7. Tenta uma única vez as saídas disponíveis para conflitos de regra fiscal.
   * 8. Trata a divergência financeira opcional e reconhece o romaneio final.
   * 9. No Romaneio aciona Shift+A; comprova Receber e fecha popup sem depender da extensão.
   * 10. Após a Bluesoft confirmar o Salvar, sincroniza o status “Receber” no Firebase/InfraDesk.
   * 11. A página de histórico aberta manualmente também reconhece Salvar e sincroniza o status no Firebase.
   * 12. Confirmacao exige Receber na grade ou retorno nativo de sucesso (setReturnBuscar + close), com nfKey/operacaoId.
   * 12a. Memória JSON de lançamento exige confirmação; novas verificadas por nfKey são exclusivamente abortos com divergência definitiva.
   * 12b. AutoAbortar (persistente) controla se falhas avançam ou pausam na própria tela. Não há trava por sequência de abortos.
   * 13. Antes de lançar, pula a NF cuja própria linha da consulta já declara Receber.
   *     Para JSON exige confirmação de identidade pela chave ou NF+série+CNPJ.
   * 14. Se um pedido já vinculado deixar itens não encontrados, volta uma vez,
   *     desvincula o(s) pedido(s) identificado(s) e reexecuta a análise da extensão.
   *     Se o problema persistir, aborta/pausa sem repetir a remoção.
   * 15. Pedidos vinculados antes da seleção também entram na mesma correção única.
   *     Depois de passar pela seleção, nunca desfazer o vínculo novamente.
   *
   * A regra de falha já está preparada:
   * - primeira falha: tenta a mesma etapa mais uma vez;
   * - segunda falha: aborta somente a nota atual e segue a fila.
   */

  // Use Ctrl + F e procure por: AJUSTES VISUAIS RÁPIDOS
  const AJUSTES_VISUAIS_RAPIDOS = {
    larguraPainel: 360,
    tamanhoMinimizado: 27,
    distanciaDireita: 12,
    distanciaInferior: 72,
  };

  const VERSAO = '0.5.46';
  const URL_CONSULTA = '/flex/operacao/consultaErrosImportacaoNfe/index.action';
  const URL_RECEBIMENTO = '/flex/comercial/recebimentoMercadorias/prosseguirComRecebimento.action';
  const URL_DIVERGENCIA_FINANCEIRA = '/flex/erp-app/areas/operacao/recebimento/divergencia-financeira/divergencia-financeira.index.jsp';
  const URL_FINAL_PATRIMONIO = '/flex/comercial/recebimentoMercadorias/prosseguirDosItensDePatrimonio.action';
  const URL_STATUS_RECEBIMENTO = '/flex/comercial/statusRecebimentoMercadorias/exibirHistorico.action';

  // =====================================================
  // FIREBASE STATUS RECEBIMENTO
  // Use Ctrl + F e procure por: FIREBASE STATUS RECEBIMENTO
  //
  // Mesmo projeto/coleção usados pela extensão "Comprador na Consulta de NF-e".
  // A gravação usa merge:true para NÃO apagar comprador, chave, produtos etc.
  // =====================================================
  const FIREBASE_STATUS_CONFIG = Object.freeze({
    apiKey: 'AIzaSyBGqqtT6_cK-m3NqePOHgJP-ADYBcXnE6I',
    authDomain: 'compradores-c0537.firebaseapp.com',
    projectId: 'compradores-c0537',
    storageBucket: 'compradores-c0537.firebasestorage.app',
    messagingSenderId: '886343500856',
    appId: '1:886343500856:web:99aa530915f3f61b21d2cd',
  });
  const FIREBASE_STATUS_APP = 'cln-compradores';
  const FIREBASE_STATUS_COLECAO = 'notas';

  // COMPRADORES + DIVERGÊNCIAS PARA WHATSAPP (local, sem escrita no Firebase).
  const CHAVE_CATALOGO_COMPRADORES = 'bs.roboLancadorNotas.compradoresCatalogo.v1';
  const CHAVE_SELECAO_COMPRADORES = 'bs.roboLancadorNotas.compradoresSelecionados.v1';
  const CHAVE_IGNORADOS_COMPRADORES = 'crf:robo:compradoresIgnorados:v1';
  const CHAVE_SETORES_CRF = 'crf:compradores:setores:v1';
  const CHAVE_SEFAZ_CRF = 'cln:sefaz-independente:resultados:v1';
  const TTL_SETORES_CRF = 3600000;
  const TTL_SEFAZ_CRF = 365 * 24 * 3600000;
  const IGNORADOS_PADRAO_CRF = ['REGINALDO S MARTINS'];
  const CHAVE_RELATORIO_DIVERGENCIAS_LEGADO = 'bs.roboLancadorNotas.divergencias.v1';
  const CHAVE_RELATORIO_DIVERGENCIAS = 'bs.roboLancadorNotas.divergencias.v2';
  const TIPOS_DIVERGENCIA = Object.freeze({
    valor: 'Valor divergente',
    valor_bruto: 'Valor bruto divergente',
    preco_unitario: 'Preço unitário divergente',
    sem_saldo: 'Produtos sem saldo',
    saldo_insuficiente: 'Saldo insuficiente',
    sem_pedido_bonificacao: 'Produtos sem pedido de bonificação',
    regra_icms: 'Regra fiscal ICMS divergente',
    regra_st: 'Regra fiscal ST divergente',
    desconto_total: 'Desconto divergente',
    valor_ipi: 'IPI divergente',
    despesas_tributadas: 'Despesas tributadas divergentes',
    despesas_nao_tributadas: 'Despesas não tributadas divergentes',
    frete: 'Frete divergente',
    frete_adicional: 'Frete adicional divergente',
    icms_st_antecipado: 'ICMS-ST divergente',
    fcp_st_antecipado: 'FCP-ST divergente',
    diferenca_icms: 'ICMS divergente',
    diferenca_fcp: 'FCP divergente',
    diferenca_desonerado: 'Desoneração divergente',
    quantidade: 'Quantidade divergente',
    sem_pedido: 'Sem pedido',
    sem_produtos_cadastrados: 'Sem produtos cadastrados',
    itens: 'Divergência de itens (conferir tipo)',
    comercial: 'Divergência comercial',
    financeira: 'Divergência financeira',
    fiscal: 'Divergência fiscal',
    custo_preco: 'Bloqueio de custo/preço',
    outros: 'Outra divergência',
  });
  // PRÉ-LANÇAMENTO: integração somente leitura com Compradores v2.8.0.
  const CHAVES_COMPRADORES_PRE_CADASTRO = [
    'bsa:compradores-por-nf:local:v2', 'bsa:compradores-por-nf:sessao:v1',
  ];
  const TTL_CADASTRO_NF_LIMPO_MS = 7 * 24 * 60 * 60 * 1000;
  const TEMPO_MAXIMO_PRE_CADASTRO_MS = 12000;
  const TEMPO_MAXIMO_COMPRADOR_PRE_CADASTRO_MS = 60000;
  const ETAPA_PRE_CADASTRO = 'verificando_cadastro_pre_lancamento';
  const CHAVE_ESTADO = 'bs.roboLancadorNotas.estado.v1';
  const CHAVE_AJUSTES = 'bs.roboLancadorNotas.ajustes.v1';

  // STATUS MANUAL FIREBASE
  // Use Ctrl + F e procure por: STATUS MANUAL FIREBASE
  const CHAVE_STATUS_FIREBASE_PENDENTE = 'bs.roboLancadorNotas.statusFirebasePendente.v1';
  const ATRASO_CONFIRMACAO_STATUS_MANUAL_MS = 1600;
  // Use Ctrl + F e procure por: MEMORIA DE NOTAS VERIFICADAS
  // Fica separada da fila atual para sobreviver a recarregamentos e novos mapeamentos.
  const CHAVE_VERIFICADAS = 'bs.roboLancadorNotas.verificadas.v1';
  const CHAVE_MIGRACAO_VERIFICADAS = 'bs.roboLancadorNotas.verificadas.migracao.v1';
  // Chave de acesso (44 dígitos) permite pular JSON ANTES da pesquisa.
  // Consultar e lançar têm memórias distintas: consulta não bloqueia um lançamento futuro.
  const CHAVE_JSON_CONSULTADAS = 'bs.roboLancadorNotas.chavesJsonConsultadas.v1';
  const CHAVE_JSON_LANCADAS = 'bs.roboLancadorNotas.chavesJsonLancadas.v1';
  const CHAVE_MIGRACAO_JSON = 'bs.roboLancadorNotas.chavesJson.migracao.v1';
  const CHAVE_SINAL_AUTOLIB = 'bs.autolib.statusReceber.v1';
  const CHAVE_SALVAR_AUTOLIB = 'bs.autolib.statusReceber.salvarAcionado.v1';
  const CHAVE_CONFIRMACAO_NATIVA_AUTOLIB = 'bs.autolib.statusReceber.confirmacaoNativa.v1';
  const TEMPO_MAXIMO_LIBERACAO_ROMANEIO = 45000;
  const TEMPO_ACEITAR_SEM_COMPROVACAO_MS = 8000;
  const TEMPO_MAXIMO_EXTENSAO_FINANCEIRA_MS = 12000;
  const NOME_JANELA_UNICA = 'bs_robo_lancamento_nota_unica';
  // Cada popup mantém o nfKey que o abriu através das navegações por conversationId.
  const CHAVE_IDENTIDADE_JANELA = 'bs.roboLancadorNotas.identidadeJanela.v1';
  const ABA_ID = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const LIMITE_HISTORICO = 60;
  const TEMPO_MAXIMO_ABERTURA = 20000;
  const TEMPO_MAXIMO_TRANSICAO = 20000;
  // V0.5.22: cada etapa da recuperação de pedidos tem seu próprio relógio.
  const TEMPO_MAXIMO_CORRECAO_PEDIDOS = 60000;
  const TEMPO_MAXIMO_ANALISE_PEDIDOS = 60000; // Extensões antigas.
  const TEMPO_MAXIMO_ANALISE_PEDIDOS_V2 = 300000;
  const TEMPO_MAXIMO_SEM_PROGRESSO_PEDIDOS_V2 = 90000; // Retry individual pode revalidar cadastro após preview.
  // Marcador da extensão ausente: não esperar toda a análise.
  const TEMPO_MAXIMO_INICIAR_ANALISE_PEDIDOS = 12000;

  const INTERVALO_MONITOR = 350;

  // =====================================================
  // FILA JSON DE CHAVES — PESQUISA UMA POR UMA
  // Use Ctrl + F e procure por: FILA JSON DE CHAVES
  // =====================================================
  // Depois do Enter, o robô NÃO clica em Buscar nem dispara outra pesquisa.
  // Ele aguarda somente a consulta automática da própria tela.
  // No modo consulta: se não aparecer em 5s, segue (comportamento preservado).
  // No modo lançamento: até 6s para a NF aparecer, sem alterar o modo consulta.
  // Resposta explícita "nenhuma nota" pode encerrar antes, após estabilizar.
  const TEMPO_MAXIMO_PESQUISA_CHAVE = 5000;
  const TEMPO_MAXIMO_PESQUISA_CHAVE_LANCAR = 6000;
  const TEMPO_MINIMO_RESPOSTA_VAZIA_ESTAVEL = 650;
  // A extensão pode demorar para calcular compradores ausentes do cache Firebase.
  const TEMPO_MAXIMO_COMPRADOR_CHAVE = 60000;
  // Mesmo após a coluna sinalizar "pronta" sem nome, aguardamos até 12 segundos.
  // Ctrl+F: ESPERA EXTRA COMPRADOR JSON
  const TEMPO_EXTRA_SEM_COMPRADOR_CHAVE = 12000;

  // MODO JSON CONSULTA
  // Depois que a linha apareceu, damos uma pequena margem para os ícones
  // e a coluna Carga terminarem de montar antes de ler/gravar o resultado.
  // CONSULTA_RAPIDA_JSON
  // Achou a linha: espera exatamente ~1 segundo e parte para a próxima.
  // Não achou: abandona em 5 segundos e parte para a próxima.
  const TEMPO_APOS_ENCONTRAR_CONSULTA_JSON = 1000;
  const TEMPO_MAXIMO_NFKEY_CONSULTA_JSON = 1000;
  const INTERVALO_PULSO_CONSULTA_JSON = 100;

  let timerConsultaRapidaJson = null;

  // Use Ctrl + F e procure por: REGRA VENCIMENTO DIVERGENCIA FINANCEIRA
  const MAX_DIFERENCA_VENCIMENTO_FINANCEIRO_DIAS = 7;
  const DIAS_PROXIMO_VENCIMENTO_FINANCEIRO = 3;

  const ESTADO_INICIAL = {
    versao: 1,
    fila: [],
    indiceAtual: 0,
    executando: false,
    pausado: false,
    etapaAntesPausa: '',
    etapa: 'sem_fila',
    mensagem: 'Clique em “Mapear” para localizar as notas com comprador.',
    nfKeyAtual: '',
    controladorId: '',
    aberturaSolicitadaEm: 0,
    acaoAtual: '',
    acaoSolicitadaEm: 0,
    acaoDocumentoId: '',
    ultimaTela: '',
    alertaSistema: '',
    alertaEm: '',
    tentativas: {},
    recuperacaoPedidos: null,
    nfKeySelecaoPedidosVisitada: '',
    preCadastroEsperaDesde: 0,
    divergenciaPendente: null,
    crfExec: null,
    historico: [],
    atualizadoEm: '',

    // FILA JSON DE CHAVES
    modoFila: 'grade',

    // 'lancar' = comportamento antigo.
    // 'consulta' = pesquisa e atualiza Firebase sem abrir recebimento.
    modoExecucao: 'lancar',

    pesquisaChaveIniciadaEm: 0,
    pesquisaChaveEnterEm: 0,
    pesquisaChaveResultadoEm: 0,
    pesquisaChaveAssinaturaInicial: '',
    pesquisaChaveSemCompradorDesde: 0,
    liberacaoRomaneioId: '',
    liberacaoRomaneioIniciadaEm: 0,
  };

  let painel = null;
  let janelaNota = null;
  let fechamentoAdiamentoTecnico = null;
  const TEMPO_FECHAMENTO_ADIAMENTO_MS = 3000;
  let monitorOcupado = false;
  // Resultado transitório, nunca reutilizado por outra fila/nota ou após uma pausa.
  let preCadastroEmCurso = null;
  // Cada verificação de estabilidade possui seu próprio relógio.
  // Isso evita que duas verificações consecutivas (ex.: datas e status
  // da divergência financeira) reiniciem o tempo uma da outra.
  const estabilidadePorChave = new Map();

  // Cada documento/janela de recebimento fica preso à nota que o originou.
  // Isso impede uma janela antiga de avançar/abortar a próxima nota da fila.
  let nfKeyDonaDoDocumento = '';
  let documentoEncerradoParaRobo = false;
  const ALERTA_NATIVO = window.alert.bind(window);

  // FIREBASE STATUS RECEBIMENTO
  let firestoreStatus = null;
  let firebaseStatusInicializacao = null;
  const gravacoesStatusFirebaseEmAndamento = new Map();

  async function obterFirestoreStatus() {
    if (firestoreStatus) return firestoreStatus;
    if (firebaseStatusInicializacao) return firebaseStatusInicializacao;

    firebaseStatusInicializacao = (async () => {
      if (!window.firebase?.initializeApp || !window.firebase?.auth || !window.firebase?.firestore) {
        throw new Error('SDK Firebase não carregou no Robô Lançador.');
      }

      let app;
      try {
        app = window.firebase.app(FIREBASE_STATUS_APP);
      } catch {
        app = window.firebase.initializeApp(
          FIREBASE_STATUS_CONFIG,
          FIREBASE_STATUS_APP,
        );
      }

      const auth = app.auth();
      if (!auth.currentUser) {
        await auth.signInAnonymously();
      }

      firestoreStatus = app.firestore();
      return firestoreStatus;
    })().catch((erro) => {
      firebaseStatusInicializacao = null;
      throw erro;
    });

    return firebaseStatusInicializacao;
  }

  function chaveAcessoDaNotaParaFirebase(nota) {
    const candidatos = [
      nota?.chaveAcesso,
      nota?.chave,
      nota?.nfChave,
    ];

    for (const candidato of candidatos) {
      const chave = somenteNumeros(candidato);
      if (chave.length === 44) return chave;
    }

    return '';
  }

  async function gravarStatusRecebimentoFirebase(nota, statusRecebimento) {
    const nfKey = somenteNumeros(nota?.nfKey);
    const status = normalizarTexto(statusRecebimento);

    if (!nfKey || !status) return false;

    const assinatura = `${nfKey}|${status}`;
    if (gravacoesStatusFirebaseEmAndamento.has(assinatura)) {
      return gravacoesStatusFirebaseEmAndamento.get(assinatura);
    }

    const tarefa = (async () => {
      const db = await obterFirestoreStatus();
      const agora = Date.now();
      const dados = {
        nfKey,
        statusRecebimento: status,
        metadadosLinhaAtualizadosEmMs: agora,
        statusRecebimentoAtualizadoEmMs: agora,
        origemStatusRecebimento: 'robo_lancador_notas',
      };

      const chaveAcesso = chaveAcessoDaNotaParaFirebase(nota);
      if (chaveAcesso) {
        dados.chaveAcesso = chaveAcesso;
      }

      await db
        .collection(FIREBASE_STATUS_COLECAO)
        .doc(nfKey)
        .set(dados, { merge: true });

      console.info(
        '[Robô Lançador] Firebase atualizado:',
        nfKey,
        status,
        chaveAcesso || '(chave preservada do documento existente)',
      );

      return true;
    })();

    gravacoesStatusFirebaseEmAndamento.set(assinatura, tarefa);

    try {
      return await tarefa;
    } finally {
      gravacoesStatusFirebaseEmAndamento.delete(assinatura);
    }
  }

  function gravarStatusRecebimentoFirebaseDiscretamente(nota, statusRecebimento) {
    // O Firebase é complemento visual/integração com o InfraDesk.
    // Uma falha de rede/Firebase NÃO pode parar o lançamento na Bluesoft.
    gravarStatusRecebimentoFirebase(
      { ...(nota || {}) },
      statusRecebimento,
    ).catch((erro) => {
      console.warn(
        '[Robô Lançador] Não consegui sincronizar o status no Firebase:',
        normalizarTexto(erro?.message || erro),
      );
    });
  }

  // =====================================================
  // STATUS MANUAL FIREBASE
  // Use Ctrl + F e procure por: STATUS MANUAL FIREBASE
  //
  // Esta parte funciona mesmo quando a página
  // exibirHistorico.action?nfKey=... é aberta diretamente.
  // Não depende de fila, window.name ou notaAtual().
  // =====================================================

  function nfKeyDaPaginaStatusManual() {
    try {
      const url = new URL(location.href);
      const daUrl = somenteNumeros(url.searchParams.get('nfKey') || '');
      if (daUrl) return daUrl;
    } catch {
      // Continua pelos campos da página.
    }

    const candidatos = [
      document.querySelector('input[name="nfKey"]')?.value,
      document.querySelector('input[name="notaFiscalKey"]')?.value,
      document.querySelector('#nfKey')?.value,
      document.querySelector('#notaFiscalKey')?.value,
    ];

    for (const candidato of candidatos) {
      const valor = somenteNumeros(candidato);
      if (valor) return valor;
    }

    return '';
  }

  function statusSelecionadoDaPaginaStatusManual() {
    const select = document.querySelector('#tipoOcorrenciaRecebimentoKey');
    if (!select) return null;

    const opcao = select.options?.[select.selectedIndex] || null;
    const statusRecebimento = normalizarTexto(opcao?.textContent || '');

    if (!statusRecebimento) return null;

    return {
      valor: String(select.value || ''),
      statusRecebimento,
    };
  }

  function lerStatusFirebasePendente() {
    try {
      const bruto = JSON.parse(localStorage.getItem(CHAVE_STATUS_FIREBASE_PENDENTE) || 'null');
      if (!bruto || typeof bruto !== 'object') return null;

      const nfKey = somenteNumeros(bruto.nfKey);
      const statusRecebimento = normalizarTexto(bruto.statusRecebimento);
      const criadoEm = Number(bruto.criadoEm || 0);
      const confirmarDepoisDe = Number(bruto.confirmarDepoisDe || 0);

      if (!nfKey || !statusRecebimento || !criadoEm) return null;

      // Pendente muito antigo não deve reaparecer para sempre.
      if (Date.now() - criadoEm > 10 * 60 * 1000) {
        localStorage.removeItem(CHAVE_STATUS_FIREBASE_PENDENTE);
        return null;
      }

      return {
        ...bruto,
        nfKey,
        statusRecebimento,
        criadoEm,
        confirmarDepoisDe,
      };
    } catch {
      return null;
    }
  }

  function salvarStatusFirebasePendente(nfKey, statusRecebimento) {
    const registro = {
      nfKey: somenteNumeros(nfKey),
      statusRecebimento: normalizarTexto(statusRecebimento),
      criadoEm: Date.now(),
      confirmarDepoisDe: Date.now() + ATRASO_CONFIRMACAO_STATUS_MANUAL_MS,
      urlOrigem: location.href,
    };

    if (!registro.nfKey || !registro.statusRecebimento) return null;

    localStorage.setItem(
      CHAVE_STATUS_FIREBASE_PENDENTE,
      JSON.stringify(registro),
    );

    return registro;
  }

  function limparStatusFirebasePendente(nfKey = '') {
    const atual = lerStatusFirebasePendente();
    if (!atual) {
      localStorage.removeItem(CHAVE_STATUS_FIREBASE_PENDENTE);
      return;
    }

    const chave = somenteNumeros(nfKey);
    if (!chave || atual.nfKey === chave) {
      localStorage.removeItem(CHAVE_STATUS_FIREBASE_PENDENTE);
    }
  }

  let timerStatusFirebasePendente = null;
  let processandoStatusFirebasePendente = false;

  function agendarProcessamentoStatusFirebasePendente(atrasoMs = 0) {
    if (timerStatusFirebasePendente) {
      clearTimeout(timerStatusFirebasePendente);
    }

    timerStatusFirebasePendente = window.setTimeout(() => {
      timerStatusFirebasePendente = null;
      processarStatusFirebasePendente().catch((erro) => {
        console.warn(
          '[Robô Lançador] Falha ao processar status Firebase pendente:',
          normalizarTexto(erro?.message || erro),
        );
      });
    }, Math.max(0, Number(atrasoMs || 0)));
  }

  async function processarStatusFirebasePendente() {
    if (processandoStatusFirebasePendente) return false;

    const pendente = lerStatusFirebasePendente();
    if (!pendente) return false;

    const faltaEsperar = Number(pendente.confirmarDepoisDe || 0) - Date.now();
    if (faltaEsperar > 0) {
      agendarProcessamentoStatusFirebasePendente(faltaEsperar + 50);
      return false;
    }

    // Se ainda estamos na MESMA tela de status após o clique, verificamos se
    // a Bluesoft mostrou um erro antes de escrever no Firebase.
    if (paginaAtual() === 'status_recebimento'
      && nfKeyDaPaginaStatusManual() === pendente.nfKey) {
      const erro = mensagemErroVisivel();
      if (erro) {
        limparStatusFirebasePendente(pendente.nfKey);
        console.warn(
          '[Robô Lançador] Bluesoft mostrou erro após Salvar; Firebase não foi alterado:',
          erro,
        );
        return false;
      }
    }

    processandoStatusFirebasePendente = true;

    try {
      await gravarStatusRecebimentoFirebase(
        { nfKey: pendente.nfKey },
        pendente.statusRecebimento,
      );

      limparStatusFirebasePendente(pendente.nfKey);

      console.info(
        '[Robô Lançador] Status manual sincronizado no Firebase:',
        pendente.nfKey,
        pendente.statusRecebimento,
      );

      return true;
    } finally {
      processandoStatusFirebasePendente = false;
    }
  }

  function statusEstaSendoControladoPelaFila(nfKey) {
    const estado = lerEstado();
    const nota = notaAtual(estado);

    return Boolean(
      estado.executando
      && nota
      && somenteNumeros(nota.nfKey) === somenteNumeros(nfKey)
    );
  }

  function instalarCapturaStatusManualFirebase() {
    if (paginaAtual() !== 'status_recebimento') return;
    if (document.documentElement.dataset.rlnStatusManualFirebase === '1') return;

    document.documentElement.dataset.rlnStatusManualFirebase = '1';

    console.info(
      '[Robô Lançador] Página de status reconhecida para sincronização Firebase.',
      nfKeyDaPaginaStatusManual() || '(nfKey aguardando DOM)',
    );

    document.addEventListener('click', (evento) => {
      const alvo = evento.target instanceof Element ? evento.target : null;
      const botao = alvo?.closest?.('#btnSalvar');
      if (!botao) return;

      const nfKey = nfKeyDaPaginaStatusManual();
      const status = statusSelecionadoDaPaginaStatusManual();

      if (!nfKey || !status?.statusRecebimento) {
        console.warn(
          '[Robô Lançador] Clique em Salvar detectado, mas não consegui ler nfKey/status.',
        );
        return;
      }

      // Se esta tela pertence à fila automática, NÃO antecipamos o Firebase.
      // A lógica v0.4.3 continua sendo a autoridade: grava somente depois que
      // a consulta confirma que a NF realmente saiu.
      if (statusEstaSendoControladoPelaFila(nfKey)) {
        console.info(
          '[Robô Lançador] Salvar pertence à fila automática; Firebase será atualizado após a confirmação da Bluesoft.',
          nfKey,
          status.statusRecebimento,
        );
        return;
      }

      // Tela aberta manualmente: cria uma pendência antes do submit.
      // Assim, mesmo se a Bluesoft recarregar/fechar a página, outra aba do
      // mesmo domínio consegue terminar a gravação após a pequena janela de segurança.
      const pendente = salvarStatusFirebasePendente(
        nfKey,
        status.statusRecebimento,
      );

      if (!pendente) return;

      console.info(
        '[Robô Lançador] Salvar manual detectado; aguardando confirmação curta antes do Firebase:',
        nfKey,
        status.statusRecebimento,
      );

      agendarProcessamentoStatusFirebasePendente(
        ATRASO_CONFIRMACAO_STATUS_MANUAL_MS + 50,
      );
    }, true);

    // Se esta página nasceu de um reload depois do Salvar, pode existir uma
    // pendência criada pelo documento anterior.
    const pendente = lerStatusFirebasePendente();
    if (pendente) {
      const atraso = Math.max(
        0,
        Number(pendente.confirmarDepoisDe || 0) - Date.now(),
      );
      agendarProcessamentoStatusFirebasePendente(atraso + 50);
    }
  }

  function normalizarTexto(valor) {
    return String(valor ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizarComparacao(valor) {
    return normalizarTexto(valor)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  function somenteNumeros(valor) {
    return String(valor ?? '').replace(/\D/g, '');
  }

  function escaparHtml(valor) {
    return String(valor ?? '').replace(/[&<>'"]/g, (caractere) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&#39;',
      '"': '&quot;',
    })[caractere]);
  }

  function agoraHora() {
    return new Date().toLocaleTimeString('pt-BR');
  }

  function paginaAtual() {
    const caminho = location.pathname.replace(/\/{2,}/g, '/');
    if (caminho.includes(URL_CONSULTA)) return 'consulta';
    if (caminho.includes(URL_STATUS_RECEBIMENTO)) return 'status_recebimento';
    if (caminho.includes(URL_DIVERGENCIA_FINANCEIRA)) return 'divergencia_financeira';
    if (caminho.includes(URL_FINAL_PATRIMONIO)) return 'final_patrimonio';
    if (caminho.includes(URL_RECEBIMENTO)) return 'recebimento';
    return 'outra';
  }

  // Use Ctrl + F e procure por: QUALQUER ROTA DA BLUESOFT
  //
  // A fila só nasce/controla novas notas na tela principal da consulta.
  // Depois do clique, a janela nomeada continua sendo a "janela da nota"
  // mesmo que a Bluesoft navegue para outra URL dentro do mesmo domínio.
  function ehTelaInicialDoRobo() {
    return paginaAtual() === 'consulta';
  }

  function ehJanelaDoFluxo() {
    return window.name === NOME_JANELA_UNICA;
  }

  function deveExecutarRoboNestaPagina() {
    // STATUS MANUAL FIREBASE
    // A página de histórico/status também precisa carregar o Tampermonkey
    // quando for aberta DIRETAMENTE em uma aba normal, sem window.name.
    return ehTelaInicialDoRobo()
      || paginaAtual() === 'status_recebimento'
      || ehJanelaDoFluxo();
  }

  function estadoSeguro(parcial) {
    const bruto = parcial && typeof parcial === 'object' ? parcial : {};
    return {
      ...ESTADO_INICIAL,
      ...bruto,
      fila: Array.isArray(bruto.fila) ? bruto.fila : [],
      modoFila: bruto.modoFila === 'chaves_json' ? 'chaves_json' : 'grade',
      modoExecucao: bruto.modoExecucao === 'consulta' ? 'consulta' : 'lancar',
      tentativas: bruto.tentativas && typeof bruto.tentativas === 'object'
        ? bruto.tentativas
        : {},
      recuperacaoPedidos: bruto.recuperacaoPedidos && typeof bruto.recuperacaoPedidos === 'object'
        ? bruto.recuperacaoPedidos
        : null,
      historico: Array.isArray(bruto.historico) ? bruto.historico : [],
    };
  }

  function lerEstado() {
    try {
      return estadoSeguro(JSON.parse(localStorage.getItem(CHAVE_ESTADO) || '{}'));
    } catch {
      return estadoSeguro({});
    }
  }

  function salvarEstado(novoEstado) {
    const pronto = estadoSeguro({
      ...novoEstado,
      atualizadoEm: new Date().toISOString(),
    });
    localStorage.setItem(CHAVE_ESTADO, JSON.stringify(pronto));
    atualizarPainel(pronto);
    atualizarMarcacoesDaGrade(pronto);
    return pronto;
  }

  function alterarEstado(transformador) {
    return salvarEstado(transformador(lerEstado()));
  }

  function registrar(mensagem, tipo = 'info') {
    return alterarEstado((estado) => ({
      ...estado,
      historico: [
        ...estado.historico,
        {
          em: new Date().toISOString(),
          hora: agoraHora(),
          tipo,
          mensagem: normalizarTexto(mensagem),
          etapa: estado.etapa,
          pagina: paginaAtual(),
        },
      ].slice(-LIMITE_HISTORICO),
    }));
  }

  function alertaDoRobo(mensagem) {
    ALERTA_NATIVO(String(mensagem ?? ''));
  }

  function instalarInterceptadorDeAlertas() {
    if (window.alert?.__rlnInterceptado) return;

    const interceptado = function (mensagem) {
      const texto = normalizarTexto(mensagem) || 'A Bluesoft exibiu um alerta sem texto.';
      const estado = lerEstado();
      if (estado.executando && notaAtual(estado)) {
        salvarEstado({
          ...estado,
          pausado: true,
          etapa: 'alerta_do_sistema',
          alertaSistema: texto,
          alertaEm: new Date().toISOString(),
          acaoAtual: '',
          acaoSolicitadaEm: 0,
          mensagem: `A Bluesoft exibiu um alert: ${texto} O robô foi pausado para sua decisão.`,
        });
        registrar(`Automação pausada por alert da Bluesoft: ${texto}`, 'aviso');
      }
      return ALERTA_NATIVO(mensagem);
    };

    Object.defineProperty(interceptado, '__rlnInterceptado', { value: true });
    window.alert = interceptado;
  }

  function notaAtual(estado = lerEstado()) {
    return estado.fila[estado.indiceAtual] || null;
  }

  // AutoAprovar e AutoAbortar são independentes e persistem no navegador.
  function lerAjustes() {
    let salvo = {};
    try { salvo = JSON.parse(localStorage.getItem(CHAVE_AJUSTES) || '{}') || {}; } catch {}
    return {
      minimizado: Boolean(salvo.minimizado),
      autoAprovacaoDivergencias: Boolean(salvo.autoAprovacaoDivergencias),
      // Padrão true para preservar o comportamento anterior até o operador alterar.
      autoAbortar: salvo.autoAbortar === undefined ? true : Boolean(salvo.autoAbortar),
      // Marcado por padrão; false explícito é respeitado em todas as janelas.
      priorizarPedidosAntigos: salvo.priorizarPedidosAntigos !== false,
      modoPedidosCRF: ['melhor','antigo','novo'].includes(salvo.modoPedidosCRF) ? salvo.modoPedidosCRF : 'melhor',
      pularFalhasPesquisaPedidos: salvo.pularFalhasPesquisaPedidos === true,
      falhaAutoAprovacao: 'abortar',
      acaoItensBloqueadosCustoPreco: 'abortar',
      acaoTelaDesconhecida: 'abortar',
    };
  }

  // AutoAbortar OFF é a trava geral de avanço por falha de lançamento.
  // A preferência de adiamento técnico permanece salva, mas só vale com a trava ligada.
  function podeAdiarFalhaTecnicaPedidos(ajustes = lerAjustes()) {
    return ajustes.autoAbortar === true && ajustes.pularFalhasPesquisaPedidos === true;
  }

  function salvarAjustes(parcial = {}) {
    const atuais = lerAjustes();
    localStorage.setItem(CHAVE_AJUSTES, JSON.stringify({ ...atuais, ...parcial }));
  }

  // =====================================================
  // MEMÓRIA DE NOTAS VERIFICADAS
  // =====================================================
  function lerNotasVerificadas() {
    try {
      const salvo = JSON.parse(localStorage.getItem(CHAVE_VERIFICADAS) || '[]');
      if (!Array.isArray(salvo)) return new Set();
      return new Set(salvo.map((nfKey) => somenteNumeros(nfKey)).filter(Boolean));
    } catch {
      return new Set();
    }
  }

  function salvarNotasVerificadas(verificadas) {
    const lista = [...verificadas]
      .map((nfKey) => somenteNumeros(nfKey))
      .filter(Boolean);
    localStorage.setItem(CHAVE_VERIFICADAS, JSON.stringify([...new Set(lista)]));
    atualizarPainel();
    atualizarMarcacoesDaGrade();
  }

  function marcarNotaVerificada(nfKey) {
    const chave = somenteNumeros(nfKey);
    if (!chave) return false;
    const verificadas = lerNotasVerificadas();
    if (verificadas.has(chave)) return false;
    verificadas.add(chave);
    salvarNotasVerificadas(verificadas);
    return true;
  }

  function chaveDeMemoriaJson(modo = 'lancar') {
    return modo === 'consulta' ? CHAVE_JSON_CONSULTADAS : CHAVE_JSON_LANCADAS;
  }

  function lerChavesJsonVerificadas(modo = 'lancar') {
    try {
      const salvo = JSON.parse(localStorage.getItem(chaveDeMemoriaJson(modo)) || '[]');
      return new Set(Array.isArray(salvo)
        ? salvo.map(somenteNumeros).filter(chave => chave.length === 44) : []);
    } catch { return new Set(); }
  }

  function marcarChaveJsonVerificada(chaveAcesso, modo = 'lancar') {
    const chave = somenteNumeros(chaveAcesso);
    if (chave.length !== 44) return false;
    const verificadas = lerChavesJsonVerificadas(modo);
    if (verificadas.has(chave)) return false;
    verificadas.add(chave);
    localStorage.setItem(chaveDeMemoriaJson(modo), JSON.stringify([...verificadas]));
    atualizarPainel();
    return true;
  }

  function migrarChavesJsonDaFilaAnterior() {
    if (localStorage.getItem(CHAVE_MIGRACAO_JSON) === '1') return;
    const estado = lerEstado();
    if (estado.modoFila === 'chaves_json') {
      const consulta = lerChavesJsonVerificadas('consulta');
      const lancar = lerChavesJsonVerificadas('lancar');
      const verificadasNf = lerNotasVerificadas();
      for (const nota of estado.fila) {
        const chave = somenteNumeros(nota.chaveAcesso);
        if (chave.length !== 44) continue;
        if (estado.modoExecucao === 'consulta' && ['consultada', 'nao_encontrada'].includes(nota.status)) {
          consulta.add(chave);
        }
        if (estado.modoExecucao === 'lancar' && (
          (nota.status === 'concluida' && nota.finalizadaEm) ||
          (nota.status === 'ignorada' && nota.statusRecebimentoJaExistente === 'Receber' && nota.finalizadaEm)
        )) {
          lancar.add(chave);
        }
      }
      localStorage.setItem(CHAVE_JSON_CONSULTADAS, JSON.stringify([...consulta]));
      localStorage.setItem(CHAVE_JSON_LANCADAS, JSON.stringify([...lancar]));
    }
    localStorage.setItem(CHAVE_MIGRACAO_JSON, '1');
  }

  function totalMemoriasVerificadas() {
    return lerNotasVerificadas().size
      + lerChavesJsonVerificadas('lancar').size
      + lerChavesJsonVerificadas('consulta').size;
  }

  function migrarVerificadasDaFilaAtual() {
    // V0.5.29: não importar recebimentos antigos nem recriar memória limpa.
    // Os registros existentes (inclusive recuperados manualmente) ficam intactos.
    if (localStorage.getItem(CHAVE_MIGRACAO_VERIFICADAS) === '1') return;
    localStorage.setItem(CHAVE_MIGRACAO_VERIFICADAS, '1');
  }

  // V0.5.29: verificada (resultado de negócio) não equivale a recebida.
  // Nunca usar um relatório antigo como evidência de uma nova finalização.
  function motivoTecnicoParaMemoria(motivo) {
    const texto = normalizarComparacao(motivo);
    return /falha tecnica|falha repetida \d+\/\d+|contexto inconsistente|pesquisa inconclusiva|\btimeout\b|\bhttp\s*(?:5\d\d|429|408)\b|bad gateway|gateway timeout|erro interno do servidor|janela fechou|nao mudou (?:de tela|dentro do tempo)|sem mudar de tela|tempo (?:limite|esperado)|nao respondeu|tela de recebimento desconhecida|controle .{0,40}auto aprovacao.{0,40}nao apareceu|nao (?:foi possivel|consegui|conseguiu) confirmar (?:o comprador|os compradores|o cadastro)/.test(texto);
  }

  function abortoComResultadoDefinitivo(registro, motivo, opcoes = {}) {
    if (opcoes.marcarVerificada === false || opcoes.falhaTecnica === true || motivoTecnicoParaMemoria(motivo)) return false;
    // Cancelamento não é uma divergência comercial/fiscal/financeira ou de pedidos.
    if (opcoes.cancelamentoConfirmado === true) return false;
    return Boolean(registro && registro.statusFinal === 'abortada' &&
      Array.isArray(registro.tipos) && registro.tipos.some(tipo =>
        Object.hasOwn(TIPOS_DIVERGENCIA, tipo) && !['itens', 'outros'].includes(tipo)));
  }

  function candidatosRecuperarVerificadas(estado, registros, chavesGrade, verificadas, desde) {
    const filaPorNf = new Map(estado.fila.map(n => [somenteNumeros(n.nfKey), n]));
    return Object.entries(registros).flatMap(([key, r]) => {
      const nf = somenteNumeros(r?.nfKey);
      const fim = Date.parse(r?.finalizadaEm || '');
      if (!nf || key !== nf || !chavesGrade.has(nf) || verificadas.has(nf) ||
          !Number.isFinite(fim) || fim < desde || fim > Date.now() ||
          !abortoComResultadoDefinitivo(r, r.motivo) || r.verificacaoDefinitiva === false) return [];
      const atual = filaPorNf.get(nf);
      // Se ainda temos evidência de uma tentativa posterior não conclusiva, não
      // restaurar um registro antigo. Nunca incluir nota adiada da fila disponível.
      if (atual?.status === 'adiada_tecnica' ||
          (atual?.finalizadaEm && Date.parse(atual.finalizadaEm) >= fim &&
            (['nao_confirmada', 'ignorada'].includes(atual.status) ||
              atual.verificadaNoMapeamento === false || motivoTecnicoParaMemoria(atual.detalheStatus)))) return [];
      return [r];
    });
  }

  function recuperarVerificadasDoRelatorio() {
    if (paginaAtual() !== 'consulta') return;
    const estado = lerEstado();
    if (estado.executando && estado.indiceAtual < estado.fila.length) {
      alertaDoRobo('Termine a fila antes de recuperar verificadas.'); return;
    }
    const hoje = new Date();
    const pad = n => String(n).padStart(2, '0');
    const padrao = `${hoje.getFullYear()}-${pad(hoje.getMonth()+1)}-${pad(hoje.getDate())} 00:00`;
    const entrada = window.prompt('Recuperar somente divergências da grade atual, registradas desde qual data/hora local?\nFormato: AAAA-MM-DD HH:mm', padrao);
    if (entrada === null) return;
    const texto = entrada.trim();
    const desde = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(texto) ? Date.parse(texto.replace(' ', 'T')) : NaN;
    if (!Number.isFinite(desde) || desde > Date.now()) { alertaDoRobo('Data/hora inválida. Nenhuma memória foi alterada.'); return; }
    const chaves = new Set(obterResumoDaGrade().notas.map(n => somenteNumeros(n.nfKey)));
    const candidatos = candidatosRecuperarVerificadas(estado, lerRelatorioDivergencias(), chaves, lerNotasVerificadas(), desde);
    if (!candidatos.length) { alertaDoRobo('Nenhum aborto definitivo recuperável na grade e período informados.'); return; }
    console.table(candidatos.map(r => ({ nfKey: r.nfKey, NF: r.numero, comprador: r.comprador, divergencias: r.tipos.join(', '), finalizadaEm: r.finalizadaEm })));
    const confirmou = window.confirm(`Recuperar ${candidatos.length} NF(s) como verificadas, NÃO lançadas?\n` +
      'Somente registros do relatório da grade atual, desde ' + texto + '.\n' +
      'A lista completa foi exibida no console (F12). Se o relatório contiver registros antigos que deseja reavaliar, cancele e ajuste a data/hora.\n' +
      'O histórico de uma fila já substituída não pode ser recuperado integralmente.\n\n' +
      'Após confirmar, clique em Mapear novamente. Nenhuma nota será alterada na Bluesoft.');
    if (!confirmou) return;
    const atual = lerEstado();
    if (atual.executando && atual.indiceAtual < atual.fila.length) return;
    const verificadas = lerNotasVerificadas();
    const finais = candidatosRecuperarVerificadas(atual, lerRelatorioDivergencias(), chaves, verificadas, desde);
    // Só recuperar o que estava na prévia confirmada pelo usuário.
    const aprovados = new Map(candidatos.map(r => [r.nfKey, r.finalizadaEm]));
    let adicionadas = 0;
    for (const r of finais) if (aprovados.get(r.nfKey) === r.finalizadaEm) {
      verificadas.add(r.nfKey); adicionadas++;
    }
    if (adicionadas) salvarNotasVerificadas(verificadas);
    registrar(`${adicionadas} divergência(s) recuperada(s) na memória de verificadas. Remapeie a grade.`, 'info');
    alertaDoRobo(`${adicionadas} NF(s) recuperada(s). Clique em Mapear antes de iniciar a fila.`);
  }

  function limparNotasVerificadas() {
    const estado = lerEstado();
    if (estado.executando && estado.indiceAtual < estado.fila.length) {
      alertaDoRobo('Pause ou termine a fila atual antes de limpar as notas verificadas.');
      return;
    }

    const quantidade = totalMemoriasVerificadas();
    if (!quantidade) {
      alertaDoRobo('Não há notas verificadas gravadas.');
      return;
    }

    const confirmou = window.confirm(
      `Limpar ${quantidade} registro(s) verificado(s) (NF e JSON)?\n\nElas poderão ser pesquisadas novamente. Isso não altera nada na Bluesoft.`,
    );
    if (!confirmou) return;

    localStorage.removeItem(CHAVE_VERIFICADAS);
    localStorage.removeItem(CHAVE_JSON_CONSULTADAS);
    localStorage.removeItem(CHAVE_JSON_LANCADAS);
    atualizarPainel();
    atualizarMarcacoesDaGrade();
    registrar('Memória de notas verificadas limpa pelo usuário.', 'aviso');
  }

  // =====================================================
  // RETOMADA DISCRETA APÓS RECARREGAR A CONSULTA
  // =====================================================
  function reassumirControleAposRecarregar() {
    if (paginaAtual() !== 'consulta') return;

    const estado = lerEstado();
    const possuiFilaAtiva = estado.executando
      && !estado.pausado
      && estado.indiceAtual < estado.fila.length
      && estado.etapa !== 'fila_concluida';

    if (!possuiFilaAtiva || estado.controladorId === ABA_ID) return;

    salvarEstado({
      ...estado,
      controladorId: ABA_ID,
      mensagem: estado.mensagem || 'Fila retomada após recarregar a página.',
    });
  }

  // =====================================================
  // ITENS BLOQUEADOS POR CUSTO/PREÇO — FORNECEDORES LIBERADOS
  // =====================================================
  function fornecedorAtualDaTela() {
    const container = document.querySelector('#fornecedor');
    const link = container?.querySelector('a[onclick*="pessoaKey="]');
    const nome = normalizarTexto(link?.textContent || container?.textContent || '')
      .replace(/\(Habilitado na SEFAZ\)/gi, '')
      .replace(/\(Inabilitado na SEFAZ\)/gi, '')
      .trim();
    const onclick = String(link?.getAttribute('onclick') || '');
    const pessoaKey = onclick.match(/pessoaKey=(\d+)/i)?.[1] || '';
    const chave = pessoaKey
      ? `pessoa:${pessoaKey}`
      : (nome ? `nome:${normalizarComparacao(nome)}` : '');

    return { chave, pessoaKey, nome };
  }

  function elementoVisivel(elemento) {
    if (!elemento || !document.documentElement.contains(elemento)) return false;
    const estilo = getComputedStyle(elemento);
    const caixa = elemento.getBoundingClientRect();
    return estilo.display !== 'none'
      && estilo.visibility !== 'hidden'
      && estilo.opacity !== '0'
      && caixa.width > 0
      && caixa.height > 0;
  }

  function linhasBrutasDaConsulta() {
    if (paginaAtual() !== 'consulta') return [];
    return Array.from(document.querySelectorAll('tr.nowrap'))
      .filter((linha) => linha.querySelector(
        'input[type="hidden"][name^="notaFiscalKey"], input[type="hidden"][id^="notaFiscalKey"]',
      ));
  }

  function linhasDaConsulta() {
    return linhasBrutasDaConsulta().filter((linha) => iconeNotaDaLinha(linha));
  }

  function nfKeyDaLinha(linha) {
    const oculto = linha.querySelector(
      'input[type="hidden"][name^="notaFiscalKey"], input[type="hidden"][id^="notaFiscalKey"]',
    );
    if (somenteNumeros(oculto?.value)) return somenteNumeros(oculto.value);
    if (somenteNumeros(linha.dataset.clnCompradorNota)) return somenteNumeros(linha.dataset.clnCompradorNota);
    return (linha.outerHTML.match(/visualizarNotaFiscal\((\d+)/) || [])[1] || '';
  }

  function iconeNotaDaLinha(linha) {
    const seletores = [
      'img#icone-nota[onclick*="visualizarNotaFiscal"]',
      '.iconeNota img[onclick*="visualizarNotaFiscal"]',
      'img.iconeNota[onclick*="visualizarNotaFiscal"]',
    ];
    for (const seletor of seletores) {
      const encontrado = linha.querySelector(seletor);
      if (encontrado) return encontrado;
    }
    return null;
  }

  function compradorDaLinha(linha) {
    const celula = linha.querySelector('.cln-comprador-nfe-celula');
    if (!celula) return { pronto: false, nome: '' };

    const renderizado = celula.getAttribute('data-cln-comprador-renderizado') === nfKeyDaLinha(linha);
    // A extensão marca a célula como "renderizada" MESMO durante "Aguardando"
    // e "Consultando produtos". Só esse atributo NÃO comprova que terminou.
    // Caso contrário o lançador pula a NF antes do Firebase/Bluesoft responder.
    const emConsulta = Boolean(celula.querySelector('.cln-comprador-nfe-status'));
    const nomes = Array.from(celula.querySelectorAll('.cln-comprador-nfe-nome'))
      .map((elemento) => normalizarTexto(elemento.textContent))
      .filter(Boolean);

    const nome = [...new Set(nomes)].join(', ');
    const comparacao = normalizarComparacao(nome);
    const catalogo = catalogoAtivoCrf();
    const valorInvalido = !nome
      || comparacao === '-'
      || comparacao.includes('sem comprador')
      || comparacao.includes('nao encontrado')
      || comparacao.includes('buscando');

    return {
      pronto: renderizado && !emConsulta && Boolean(catalogo) &&
        (valorInvalido || nomes.every(n => catalogo.has(normalizarComparacao(n)))),
      nome: valorInvalido ? '' : nome,
    };
  }

  // =====================================================
  // COMPRADORES SELECIONADOS
  // O catálogo vem da extensão Comprador na Consulta (mesma origem).
  // "todos" preserva o comportamento antigo; a seleção é persistente.
  // =====================================================
  function nomesEmComprador(comprador) {
    return String(comprador || '').split(/\s*,\s*/).map(normalizarTexto).filter(Boolean);
  }

  // CRF: catálogo confirmado pelo módulo Compradores v2.9.0; nenhum acesso Firebase.
  function catalogoAtivoCrf() {
    try {
      const c = JSON.parse(localStorage.getItem(CHAVE_SETORES_CRF) || 'null');
      const t = c?.coletadoEm;
      if (c?.v !== 1 || !Number.isFinite(t) || t > Date.now() || Date.now()-t >= TTL_SETORES_CRF || !Array.isArray(c.linhas) || !c.linhas.length) return null;
      const chaves = new Set(), nomes = new Map();
      for (const l of c.linhas) {
        const k = String(l?.setorKey || ''), nome = normalizarTexto(l?.comprador);
        if (!/^\d+$/.test(k) || chaves.has(k) || typeof l?.ativo !== 'boolean' || !nome) return null;
        chaves.add(k);
        if (l.ativo) nomes.set(normalizarComparacao(nome), nome);
      }
      return nomes.size ? nomes : null;
    } catch (_) { return null; }
  }

  function lerIgnoradosCrf() {
    try {
      const raw = localStorage.getItem(CHAVE_IGNORADOS_COMPRADORES);
      if (raw === null) return [...IGNORADOS_PADRAO_CRF];
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.every(n => typeof n === 'string' && normalizarTexto(n))) return [...new Set(arr.map(normalizarTexto))];
    } catch (_) {}
    return [...IGNORADOS_PADRAO_CRF];
  }

  function mudarIgnoradoCrf(nome, marcado) {
    nome = normalizarTexto(nome);
    if (!nome) return;
    const nomes = new Map(lerIgnoradosCrf().map(n => [normalizarComparacao(n), n]));
    if (marcado) nomes.set(normalizarComparacao(nome), nome);
    else nomes.delete(normalizarComparacao(nome));
    localStorage.setItem(CHAVE_IGNORADOS_COMPRADORES, JSON.stringify([...nomes.values()]));
    atualizarPainel();
  }

  function cancelamentoCacheCrf(nfKey) {
    const chave = String(nfKey || '');
    if (!/^\d+$/.test(chave)) return false;
    try {
      const c = JSON.parse(localStorage.getItem(CHAVE_SEFAZ_CRF) || 'null');
      const agora = Date.now();
      return c?.v === 1 && Array.isArray(c.r) && c.r.some(r => Array.isArray(r) && r.length === 3 &&
        String(r[0]) === chave && r[1] === 'C' && Number.isFinite(r[2]) && r[2] <= agora && agora-r[2] < TTL_SEFAZ_CRF);
    } catch (_) { return false; }
  }

  function lerSelecaoCompradores() {
    try {
      const salvo = JSON.parse(localStorage.getItem(CHAVE_SELECAO_COMPRADORES) || 'null');
      if (salvo?.modo !== 'selecionados' || !Array.isArray(salvo.nomes)) {
        return { modo: 'todos', nomes: [] };
      }
      return {
        modo: 'selecionados',
        nomes: [...new Set(salvo.nomes.map(normalizarTexto).filter(Boolean))],
      };
    } catch {
      return { modo: 'todos', nomes: [] };
    }
  }

  function salvarSelecaoCompradores(selecao) {
    localStorage.setItem(CHAVE_SELECAO_COMPRADORES, JSON.stringify(selecao));
    atualizarPainel();
  }

  function nomesDisponiveisCompradores() {
    return [...(catalogoAtivoCrf()?.values() || [])].sort((x,y) => x.localeCompare(y,'pt-BR'));
  }

  function compradorEstaSelecionado(nome) {
    const catalogo = catalogoAtivoCrf();
    if (!catalogo) return false;
    const nomes = nomesEmComprador(nome).map(normalizarComparacao);
    if (!nomes.length || nomes.some(n => !catalogo.has(n))) return false;
    const ignorados = new Set(lerIgnoradosCrf().map(normalizarComparacao));
    const selecao = lerSelecaoCompradores();
    const selecionados = new Set(selecao.nomes.map(normalizarComparacao));
    return nomes.some(n => !ignorados.has(n) && (selecao.modo === 'todos' || selecionados.has(n)));
  }

  function mudarSelecaoComprador(nome, marcado) {
    const nomes = nomesDisponiveisCompradores();
    const atual = lerSelecaoCompradores();
    const selecionados = new Set((atual.modo === 'todos' ? nomes : atual.nomes).map(normalizarComparacao));
    const chave = normalizarComparacao(nome);
    if (marcado) selecionados.add(chave);
    else selecionados.delete(chave);
    salvarSelecaoCompradores({
      modo: 'selecionados',
      nomes: nomes.filter(item => selecionados.has(normalizarComparacao(item))),
    });
  }

  // =====================================================
  // REGISTRO LOCAL DAS DIVERGÊNCIAS — somente aborto efetivamente finalizado.
  // Detecções durante o fluxo são provisórias e não alimentam o WhatsApp.
  // =====================================================
  function lerRelatorioDivergencias() {
    try {
      const dados = JSON.parse(localStorage.getItem(CHAVE_RELATORIO_DIVERGENCIAS) || '{}');
      return dados && typeof dados === 'object' && !Array.isArray(dados) ? dados : {};
    } catch {
      return {};
    }
  }

  function gravarRelatorioDivergencias(registros) {
    // Mantém até 2500 notas. Uma nova execução não apaga as anteriores.
    const entradas = Object.entries(registros).sort((x, y) =>
      Number(y[1]?.atualizadoEm || 0) - Number(x[1]?.atualizadoEm || 0)).slice(0, 2500);
    localStorage.setItem(CHAVE_RELATORIO_DIVERGENCIAS, JSON.stringify(Object.fromEntries(entradas)));
    atualizarPainel();
  }

  function combinarTiposDivergencia(tipos, novos) {
    const lista = [...new Set([...(Array.isArray(tipos) ? tipos : []), ...novos])]
      .filter(tipo => Object.hasOwn(TIPOS_DIVERGENCIA, tipo));
    return lista.some(tipo => tipo !== 'itens' && tipo !== 'outros')
      ? lista.filter(tipo => tipo !== 'itens' && tipo !== 'outros') : lista;
  }

  // CRF 0.5.35: impedimento acumulado é diferente de alerta provisório da tela.
  function crfExecAtual(estado = lerEstado(), nota = notaAtual(estado)) {
    const r = estado.crfExec;
    return r?.v === 1 && r.nfKey === somenteNumeros(nota?.nfKey) && r.indice === estado.indiceAtual && typeof r.id === 'string' && Array.isArray(r.bloqueios) ? r : null;
  }
  function crfNovo(estado, nota) {
    return {v:1, nfKey:somenteNumeros(nota.nfKey), indice:estado.indiceAtual, id:ABA_ID+'-'+Date.now(), inicio:Date.now(), bloqueios:[], totalizacaoOk:false, pedidoVarredura:null, autorizacao:null};
  }
  function crfAtualizar(fn) {
    const e=lerEstado(), r=crfExecAtual(e);
    if(!r || !e.executando || !conferirIdentidadeDaNota()) throw new Error('CRF: execução ou NF não comprovada; nenhuma liberação autorizada.');
    return salvarEstado({...e, crfExec:fn(r)}).crfExec;
  }
  function crfAcumular(tipo, motivo, itens=[]) {
    return crfAtualizar(r=>{
      const b={tipo,motivo:normalizarTexto(motivo),itens};
      const chave=JSON.stringify(b);
      return {...r,autorizacao:null,bloqueios:r.bloqueios.some(x=>JSON.stringify(x)===chave)?r.bloqueios:[...r.bloqueios,b]};
    });
  }
  function crfMotivo(r) {return r.bloqueios.map(b=>b.motivo).filter(Boolean).join(' / ');}
  function crfTipos(r) {return [...new Set(r?.bloqueios?.map(b=>b.tipo).filter(t=>Object.hasOwn(TIPOS_DIVERGENCIA,t))||[])];}
  function crfRelatorioValido(rel, pedido, cid) {
    return !!pedido && rel?.contract==='crf-divergencias-varredura' && rel.schemaVersion===2 && rel.nfKey===pedido.nfKey && rel.cid===cid && rel.pedidoRobo===pedido.id && rel.execucaoRobo===pedido.execucaoRobo && Number(rel.inicio)>=pedido.em-1000 && Number(rel.atualizadoEm)>=Number(rel.inicio) && rel.atualizadoEm<=Date.now()+1000 && Array.isArray(rel.itens) && Array.isArray(rel.aprovados) && Number.isInteger(rel.totalDivergencias) && rel.totalDivergencias>0 && rel.itens.length===rel.analisados && new Set(rel.itens.map(i=>i.divergenciaKey)).size===rel.itens.length;
  }
  function crfTipoCampo(c) {
    if (c.status==='regra-icms-diferente'||(c.categoria==='fiscal'&&/regra.*icms/i.test(c.motivo||'')))return 'regra_icms';
    if(c.status==='regra-st-diferente'||(c.categoria==='fiscal'&&/regra.*st/i.test(c.motivo||'')))return 'regra_st';
    if(c.chave==='total_diferenca')return '';
    return Object.hasOwn(TIPOS_DIVERGENCIA,c.chave)?c.chave:c.categoria==='fiscal'?'fiscal':'comercial';
  }
  function crfConsumirVarredura(rel) {
    for(const i of rel.itens.filter(i=>i.estado==='impeditiva')) {
      const tipos=[...new Set((i.impeditivos||[]).map(crfTipoCampo).filter(Boolean))];
      for(const t of tipos.length?tipos:['valor'])crfAcumular(t,TIPOS_DIVERGENCIA[t],[{produtoKey:String(i.produtoKey),divergenciaKey:String(i.divergenciaKey),descricao:i.descricao,campos:(i.impeditivos||[]).filter(c=>crfTipoCampo(c)===t)}]);
    }
  }
  function crfVarreduraConcluida(r) {
    if(!r?.pedidoVarredura)return true;
    try {
      const s=JSON.parse(sessionStorage.getItem('crf:divergencias:varredura:v1')||'null');
      return s?.id && s.nfKey===r.nfKey && s.pedidoRobo===r.pedidoVarredura.id && s.execucaoRobo===r.id && s.cid===r.pedidoVarredura.cid && s.fase==='concluida' && s.keys.length>0 && s.keys.every(k=>s.itens[k]?.estado==='dentro' && s.aprovados[k]?.produtoKey===s.itens[k].produtoKey);
    }catch(_){return false;}
  }
  // Somente liberação automática. O registro não é apagado ao sair de uma tela.
  function crfDecisaoFinal(r) {
    if(!r)return {ok:false,tecnica:true,motivo:'Execução CRF ausente ou não comprovada.'};
    if(r.bloqueios.length)return {ok:false,tecnica:false,motivo:crfMotivo(r)};
    if(!r.totalizacaoOk || !crfVarreduraConcluida(r))return {ok:false,tecnica:true,motivo:'Totalização ou varredura ainda não confirmada.'};
    return {ok:true};
  }

  function pendenciaDivergenciaDaNota(estado, nota) {
    const p = estado.divergenciaPendente;
    return p && p.nfKey === somenteNumeros(nota?.nfKey)
      && p.indice === estado.indiceAtual ? p : null;
  }

  function registrarDivergenciaNota(tipo, nota = notaAtual()) {
    if (!Object.hasOwn(TIPOS_DIVERGENCIA, tipo) || !nota || documentoEncerradoParaRobo) return;
    if (paginaAtual() !== 'consulta' && (!ehJanelaDoFluxo() || !conferirIdentidadeDaNota())) return;
    const estado = lerEstado();
    if (estado.modoExecucao === 'consulta' || !estado.executando) return;
    const nfKey = somenteNumeros(nota.nfKey);
    if (!nfKey || nfKey !== somenteNumeros(notaAtual(estado)?.nfKey)) return;
    const tela = paginaAtual() === 'consulta' ? 'pre_lancamento' : detectarTelaDoFluxo();
    const anterior = pendenciaDivergenciaDaNota(estado, nota);
    const tipos = combinarTiposDivergencia(anterior?.tela === tela ? anterior.tipos : [], [tipo]);
    if (anterior?.tela === tela && JSON.stringify(anterior.tipos) === JSON.stringify(tipos)) return;
    salvarEstado({ ...estado, divergenciaPendente: { nfKey, indice: estado.indiceAtual, tela, tipos } });
  }

  function registroAbortoDivergencia(nota, tipos, motivo, finalizadaEm) {
    const nfKey = somenteNumeros(nota?.nfKey);
    return {
      nfKey,
      numero: normalizarTexto(nota.nota || numeroNfDaChaveAcesso(nota.chaveAcesso) || nfKey),
      comprador: normalizarTexto(nota.comprador),
      chaveAcesso: somenteNumeros(nota.chaveAcesso),
      tipos, statusFinal: 'abortada', motivo: normalizarTexto(motivo),
      finalizadaEm, atualizadoEm: Date.parse(finalizadaEm) || Date.now(),
    };
  }

  // Migração única: v1 fica intacta, fora do relatório. Só a fila disponível
  // comprova quais registros antigos efetivamente terminaram em aborto.
  function migrarRelatorioDivergenciasLegado() {
    if (localStorage.getItem(CHAVE_RELATORIO_DIVERGENCIAS) !== null) return;
    let legado = {};
    try { legado = JSON.parse(localStorage.getItem(CHAVE_RELATORIO_DIVERGENCIAS_LEGADO) || '{}') || {}; } catch {}
    const estado = lerEstado();
    const verificadas = lerNotasVerificadas();
    const registros = {};
    if (estado.modoExecucao !== 'consulta') {
      for (const nota of estado.fila) {
        const nfKey = somenteNumeros(nota.nfKey);
        const antigo = legado[nfKey];
        if (!nfKey || nota.status !== 'abortada' || !nota.finalizadaEm || !antigo || verificadas.has(nfKey)) continue;
        // Não atribuir à execução atual um registro criado depois do aborto.
        if (Number(antigo.atualizadoEm) > Date.parse(nota.finalizadaEm) + 1000) continue;
        const tipos = combinarTiposDivergencia([], Array.isArray(antigo.tipos) ? antigo.tipos : []);
        if (!tipos.length) continue;
        registros[nfKey] = { ...registroAbortoDivergencia(nota, tipos, nota.detalheStatus, nota.finalizadaEm), migradoDoLegado: true };
      }
    }
    localStorage.setItem(CHAVE_RELATORIO_DIVERGENCIAS, JSON.stringify(registros));
  }

  function aplicarResultadoAoRelatorio(estado, nota, status, motivo, finalizadaEm, grade = null, opcoes = {}) {
    if (estado.modoExecucao === 'consulta') return;
    const nfKey = somenteNumeros(nota?.nfKey);
    if (!nfKey) return;
    const registros = lerRelatorioDivergencias();
    if (status === 'concluida' || (status === 'ignorada' && nota.statusRecebimentoJaExistente === 'Receber')) {
      if (registros[nfKey]) { delete registros[nfKey]; gravarRelatorioDivergencias(registros); }
      return;
    }
    if (status !== 'abortada') return;
    const pendente = pendenciaDivergenciaDaNota(estado, nota);
    const telaGrade = estado.ultimaTela === 'divergencia_itens' || pendente?.tela === 'divergencia_itens' || grade !== null;
    const crf = crfExecAtual(estado, nota);
    const tipos = combinarTiposDivergencia(crfTipos(crf), crf?.bloqueios?.length ? [] : telaGrade ? (grade?.tipos || []) : combinarTiposDivergencia(pendente?.tipos, tiposDivergenciaPorMotivo(motivo)))
      .filter(tipo => tipo !== 'sem_pedido' || !estado.tentativas[`${nota.nfKey}:pesquisa_pedidos_incompleta`]);
    if (!tipos.length) return; // aborto técnico/manual sem divergência identificada
    registros[nfKey] = registroAbortoDivergencia(nota, tipos, motivo, finalizadaEm);
    // Total verificado antes de abrir, restrito à NF/execução atual; não depende de TTL do cache.
    if (Number.isSafeInteger(crf?.totalFaturados) && crf.totalFaturados > 0) {
      registros[nfKey].crfTotalFaturados = crf.totalFaturados;
    }
    if(crf?.bloqueios.length) { registros[nfKey].crfBloqueios=crf.bloqueios; registros[nfKey].crfContagens=crfContagens(nota,crf); }
    if (opcoes.forcarAvancoManual === true && nota.status === 'pausada_para_analise' && pendente?.tipos?.length) {
      registros[nfKey].crfMotivoContagem = normalizarTexto(nota.detalheStatus);
    }
    registros[nfKey].crfResumoItens = crfResumoItensRelatorio(registros[nfKey]);
    if (telaGrade && grade) registros[nfKey].avaliacaoAuto = { itemKey: grade.itemKey, limites: grade.limites, impeditivos: grade.impeditivos, incertos: grade.incertos };
    registros[nfKey].verificacaoDefinitiva = abortoComResultadoDefinitivo(registros[nfKey], motivo, opcoes);
    gravarRelatorioDivergencias(registros);
    return registros[nfKey];
  }

  // V0.5.22: nunca acumula os destaques brutos dos produtos visitados.
  // Consome somente a avaliação do item atual, calculada pela Auto aprovação.
  function lerAvaliacaoGrade(doc = document) {
    const form = doc.querySelector('#formDivergencia[action*="salvarDivergencia"]');
    const tabela = doc.querySelector('#saldoDisponivel')?.closest('table.grid.alignRight');
    const item = doc.querySelector('#nfItemDivergenciaKeyProximo');
    if (!form || !tabela || !item?.value || tabela.dataset.bsaAuditReady !== '1') return null;
    try {
      const a = JSON.parse(tabela.dataset.bsaAutoAvaliacao || 'null');
      if (!a || a.contract !== 'bsa-auto-aprovacao-avaliacao' || a.schemaVersion !== 1 ||
          a.itemKey !== `sel:${item.value}` || tabela.dataset.bsaAuditItemKey !== a.itemKey ||
          !a.stamp || a.stamp !== tabela.dataset.bsaAuditStamp ||
          a.conversationId !== (form.querySelector('input[name="conversationId"]')?.value || '') ||
          !['dentro', 'impeditiva', 'inconclusiva'].includes(a.estado) || !Array.isArray(a.tipos)) return null;
      const tipos = [...new Set(a.tipos.filter(t => t === 'comercial' || t === 'fiscal'))];
      if (a.estado === 'impeditiva' ? !tipos.length : tipos.length) return null;
      return { ...a, tipos };
    } catch { return null; }
  }

  function avaliacaoPopupAtual(nota) {
    try {
      if (!janelaNota || janelaNota.closed || janelaNota.name !== NOME_JANELA_UNICA) return null;
      const identidade = JSON.parse(janelaNota.sessionStorage.getItem(CHAVE_IDENTIDADE_JANELA) || 'null');
      if (somenteNumeros(identidade?.nfKey) !== somenteNumeros(nota?.nfKey)) return null;
      const url = new URL(janelaNota.location.href);
      const nfUrl = somenteNumeros(url.searchParams.get('nfKey') || url.searchParams.get('notaFiscalKey'));
      if (nfUrl && nfUrl !== somenteNumeros(nota?.nfKey)) return null;
      return lerAvaliacaoGrade(janelaNota.document);
    } catch { return null; }
  }

  // Classifica somente sinais específicos. "Divergência de itens" sem indicação
  // clara não vira automaticamente valor ou quantidade; pode ser ajustada.
  function tiposDivergenciaPorMotivo(motivo) {
    const tipos = [];
    const texto = normalizarComparacao(motivo);
    // Não confundir ausência de cadastro com ausência de pedido.
    if (/^sem produtos cadastrados:/.test(texto)) {
      return ['sem_produtos_cadastrados'];
    }
    if (/^falha tecnica de pedidos:|^contexto inconsistente:|seguranca: sessao da nf|a selecao automatica de pedidos nao ficou segura/.test(texto)) return [];
    if (/sem pedido|nenhum pedido|itens? nao (?:encontrad|vinculad)|produtos? nao (?:encontrad|vinculad)|itens? sem vinculo|nenhum pedido vinculado|nenhum pedido foi selecionado/.test(texto)) {
      tipos.push('sem_pedido');
    }
    if (/quantidade.{0,30}diverg|diverg.{0,30}quantidade|diferenca.{0,20}quantidade/.test(texto)) {
      tipos.push('quantidade');
    }
    if (/totalizacao divergente|valor.{0,30}diverg|diverg.{0,30}valor|diferenca.{0,20}valor/.test(texto)) {
      tipos.push('valor');
    }
    if (/bloqueio custo\/preco|diferenca entre custo e preco/.test(texto)) {
      tipos.push('custo_preco');
    }
    return tipos;
  }

  function registrarDivergenciaPorMotivo(motivo) {
    if (detectarTelaDoFluxo() === 'divergencia_itens') return;
    for (const tipo of tiposDivergenciaPorMotivo(motivo)) registrarDivergenciaNota(tipo);
  }

  function registrosDoRelatorio() {
    return Object.values(lerRelatorioDivergencias())
      .filter(item => item && item.nfKey && item.statusFinal === 'abortada' && Array.isArray(item.tipos) && item.tipos.length)
      .sort((x, y) => (x.comprador || '').localeCompare(y.comprador || '', 'pt-BR')
        || (x.numero || '').localeCompare(y.numero || '', 'pt-BR', { numeric: true }));
  }

  function nomesDoRelatorio() {
    return [...new Set(registrosDoRelatorio().flatMap(item => nomesEmComprador(item.comprador)))]
      .sort((x, y) => x.localeCompare(y, 'pt-BR'));
  }

  function registrosDoCompradorRelatorio(comprador) {
    return registrosDoRelatorio().filter(item =>
      comprador === '__todos__' || (nomesEmComprador(item.comprador).some(nome => normalizarComparacao(nome) === normalizarComparacao(comprador)) &&
        (item.tipos.some(t=>t!=='custo_preco')||item.crfContagens?.grupos?.custo_preco?.fonte!=='confronto e cadastro do produto na execução'||(item.crfContagens.grupos.custo_preco.porComprador[normalizarComparacao(comprador)]||[]).length>0)));
  }

  // CRF 0.5.38: custo pode apresentar o produto principal, enquanto a NF
  // apresenta a caixa. A relação serve apenas para contagem/atribuição.
  // Nunca altera vínculo, quantidade, aprovação ou a trava do romaneio.
  function crfCodigoCustoParaContagem(i,b,dados,reg,r) {
    const p=String(i.produtoKey||'');
    if(!codigoCadastroPreValido(p))return null;
    const linhas=dados.itens;
    const ps=Array.isArray(reg.produtoCompradores)?reg.produtoCompradores:[];
    const provas=Array.isArray(r.selecao?.provas)?r.selecao.provas:[];
    const candidatos=linhas.filter(x=>{
      const k=String(x.produtoKey||'');
      if(!codigoCadastroPreValido(k)||x.semCadastro!==false)return false;
      if(k===p)return true;
      const rel=ps.filter(y=>String(y.codigo)===k);
      return (rel.length===1&&String(rel[0].produtoPrincipalKey||'')===p)||
        provas.some(pr=>String(pr.produtoOrigemPedido)===p&&String(pr.produtoPedido)===k&&String(pr.produtoKey)===k);
    });
    if(candidatos.length>1)return null; // produto principal com várias linhas possíveis
    if(candidatos.length===1){
      const k=String(candidatos[0].produtoKey);
      // Nas NFs com várias linhas, só usar equivalência se os demais
      // produtos também tiverem identidade principal conhecida; caso contrário
      // não sabemos se existe outra caixa do mesmo principal.
      if(k!==p&&linhas.length>1&&linhas.some(x=>{
        if(x.semCadastro!==false)return true;
        const regp=ps.filter(y=>String(y.codigo)===String(x.produtoKey));
        return regp.length!==1||!codigoCadastroPreValido(regp[0].produtoPrincipalKey);
      }))return null;
      return k;
    }
    // Pedido único não consulta catálogo. Em NF de uma única linha, uma única
    // ocorrência nativa de custo com a mesma descrição comprova 1/1, sem
    // presumir equivalência comercial ou conversão de embalagem.
    if(linhas.length===1&&b.itens.length===1&&linhas[0].semCadastro===false&&
      codigoCadastroPreValido(linhas[0].produtoKey)&&normalizarComparacao(i.descricao)&&
      normalizarComparacao(i.descricao)===normalizarComparacao(linhas[0].descricao)&&
      (r.totalFaturados==null||r.totalFaturados===1))return String(linhas[0].produtoKey);
    return null;
  }

  function crfContagensLegadas(nota,r) {
    try {
      const mapa=JSON.parse(localStorage.getItem('bsa:compradores-por-nf:local:v2')||'null');
      const reg=mapa?.registros?.[r.nfKey];
      const dados=reg?.dadosItensNf, validado=validarDadosCadastroPre(dados,r.nfKey);
      const setores=JSON.parse(localStorage.getItem('crf:compradores:setores:v1')||'null');
      if(!validado||!(reg.expiraEm>Date.now())||setores?.v!==1||Date.now()-setores.coletadoEm>=3600000||Date.now()<setores.coletadoEm)return null;
      const grupos={};
      for(const b of r.bloqueios){
        const g=grupos[b.tipo]||(grupos[b.tipo]={global:[],porComprador:{},incerto:false});
        if(!b.itens?.length){g.incerto=true;continue;}
        for(const i of b.itens){
          let p=String(i.produtoKey||'');
          if(b.tipo==='custo_preco'){
            p=crfCodigoCustoParaContagem(i,b,dados,reg,r);
            if(!p){g.incerto=true;continue;}
          }
          const linhas=dados.itens.filter(x=>String(x.produtoKey)===p);
          const ps=(reg.produtoCompradores||[]).filter(x=>String(x.codigo)===p);
          if(linhas.length!==1||ps.length!==1){g.incerto=true;continue;}
          const n=normalizarComparacao(ps[0].comprador);
          if(!nomesEmComprador(nota.comprador).some(x=>normalizarComparacao(x)===n)||!setores.linhas.some(x=>x.ativo===true&&String(x.setorKey)===String(ps[0].setorKey)&&normalizarComparacao(x.comprador)===n)){g.incerto=true;continue;}
          const k=String(linhas[0].indice); if(!g.global.includes(k))g.global.push(k);
          const arr=g.porComprador[n]||(g.porComprador[n]=[]);if(!arr.includes(k))arr.push(k);
        }
      }
      return {total:validado.total,grupos};
    }catch(_){return null;}
  }

  // CRF 0.5.42 — evidência de custo capturada na própria execução, não no cache da NF.
  function crfContagens(nota,r) {
    const legado=crfContagensLegadas(nota,r);
    const blocos=r.bloqueios.filter(b=>b.tipo==='custo_preco');
    if(!blocos.some(b=>b.itens?.some(i=>Object.hasOwn(i,'atribuicaoCusto'))))return legado;
    const g={global:[],porComprador:{},incerto:false,naoAtribuidos:[],fonte:'confronto e cadastro do produto na execução'};
    const totais=new Set();
    if(Number.isSafeInteger(r.totalFaturados)&&r.totalFaturados>0)totais.add(r.totalFaturados);
    const linhas=new Map(), pendentes=new Map();
    for(const b of blocos)for(const i of b.itens||[]){
      const a=i.atribuicaoCusto;
      const chave=JSON.stringify([i.produtoKey,normalizarComparacao(i.descricao)]);
      if(a?.ok===true&&String(a.nfKey)===String(r.nfKey)&&Number.isSafeInteger(a.total)&&a.total>0&&Number.isSafeInteger(a.indice)&&a.indice>0&&a.indice<=a.total&&codigoCadastroPreValido(a.produtoNf)&&normalizarComparacao(a.comprador)&&nomesEmComprador(nota.comprador).some(n=>normalizarComparacao(n)===normalizarComparacao(a.comprador))){
        totais.add(a.total);
        const k=String(a.indice), anterior=linhas.get(k);
        if(anterior&&!anterior.conflito&&(anterior.chave!==chave||anterior.a.produtoNf!==a.produtoNf||normalizarComparacao(anterior.a.comprador)!==normalizarComparacao(a.comprador))) {
          pendentes.set(anterior.chave,anterior.i);pendentes.set(chave,i);linhas.set(k,{conflito:true});
        }else if(anterior?.conflito){pendentes.set(chave,i);}
        else linhas.set(k,{chave,a,i});
      }else pendentes.set(chave,i);
    }
    const total=totais.size===1?[...totais][0]:null;
    for(const [k,l] of linhas){
      if(l.conflito)continue;
      if(!total||pendentes.has(l.chave)){pendentes.set(l.chave,l.i);continue;}
      g.global.push(k);const n=normalizarComparacao(l.a.comprador);(g.porComprador[n]||=[]).push(k);
    }
    g.naoAtribuidos=[...pendentes.values()].map(i=>({codigo:i.produtoKey,descricao:i.descricao,motivo:i.atribuicaoCusto?.motivo||'Identidade/contagem não confirmada'}));
    g.incerto=g.naoAtribuidos.length>0||!total;
    return {total:total||legado?.total||null,grupos:{...legado?.grupos,custo_preco:g}};
  }

  // CRF: contagem por linha faturada, inclusive nos abortos nativos sem varredura.
  function crfNumeroRelatorio(item) {
    return numeroNfDaChaveAcesso(item.chaveAcesso) || String(item.numero || item.nfKey).trim().replace(/^(\d+)\s*[-–—]\s*\d+$/, '$1');
  }
  function crfTotalRelatorio(item) {
    const salvo = item.crfTotalFaturados || item.crfResumoItens?.total || item.crfContagens?.total;
    if (Number.isSafeInteger(salvo) && salvo > 0) return salvo;
    // O cache do comprador é prova da quantidade de linhas, não de saldo/vínculo.
    const totais = [];
    for (const [i, chave] of CHAVES_COMPRADORES_PRE_CADASTRO.entries()) {
      try {
        const mapa = JSON.parse((i === 0 ? localStorage : sessionStorage).getItem(chave) || 'null');
        const reg = mapa?.registros?.[item.nfKey];
        if (mapa?.versao !== 1 || !reg || !(reg.expiraEm > Date.now())) continue;
        const a = validarDadosCadastroPre(reg.dadosItensNf, item.nfKey);
        if (a) totais.push(a.total);
      } catch (_) {}
    }
    return totais.length && new Set(totais).size === 1 ? totais[0] : null;
  }
  function crfResumoItensRelatorio(item) {
    // Apenas motivos inequívocos do próprio fluxo. Não converter contagem de pedidos em itens.
    const motivo = normalizarComparacao(item.crfMotivoContagem || item.motivo || '').replace(/^resultado automatico abortada: /,'');
    const total = crfTotalRelatorio(item);
    // CRF 0.5.39: a recuperação confirmou a rejeição do único pedido e o retorno sem vínculo.
    // A contagem é da NF inteira, não da quantidade de pedidos ou de linhas do erro.
    const pedidoUnicoRejeitado = /^correcao de pedidos: sem pedido: unico pedido disponivel \(\d+\) ja rejeitado pela bluesoft por itens nao encontrados(?:[.!]|$)/.test(motivo);
    const inteiro = pedidoUnicoRejeitado || /^(?:a bluesoft chegou em .*nao apresentou nenhum pedido vinculado ou disponivel para tentar vinculo|correcao de pedidos: sem pedido: nenhum pedido foi encontrado pela bluesoft apos a recuperacao|nf sem pedido de bonificacao|sem pedido: nenhum pedido foi encontrado pela bluesoft apos buscar pedidos disponiveis[.!]?$)/.test(motivo);
    const semCompativel = /^sem pedido compativel: \d+\/\d+ pedidos elegiveis consultados sem falhas e sem correspondencia com saldo positivo/.test(motivo);
    const faltantes = motivo.match(/a bluesoft mostrou (\d+) item\(ns\) nao encontrado\(s\) no\(s\) pedido\(s\) selecionado\(s\)/);
    const cadastro = motivo.match(/^sem produtos cadastrados: (\d+)\/(\d+) item\(ns\) faturado\(s\)/);
    const g = item.crfContagens?.grupos || {};
    const resumo = {total, semPedido:null, semCadastro:null, semCompativel, pedidoUnicoRejeitado};
    if (cadastro && +cadastro[1] > 0 && +cadastro[1] <= +cadastro[2] && (!total || total === +cadastro[2])) {
      resumo.total = +cadastro[2]; resumo.semCadastro = +cadastro[1];
    }
    if (total) {
      if (inteiro || semCompativel) resumo.semPedido = total;
      else if (faltantes && +faltantes[1] > 0 && +faltantes[1] <= total) resumo.semPedido = +faltantes[1];
      else if (g.sem_pedido && !g.sem_pedido.incerto && g.sem_pedido.global?.length === total) resumo.semPedido = total;
    }
    return resumo;
  }
  function textoRelatorioWhatsApp(comprador) {
    const compradores = comprador === '__todos__' ? nomesDoRelatorio() : [comprador];
    const grupos = compradores.map(nome => {
      const itens = registrosDoCompradorRelatorio(nome);
      if (!itens.length) return '';
      const linhas = itens.map(item => {
        const c=item.crfContagens, n=normalizarComparacao(nome);
        const resumo=crfResumoItensRelatorio(item);
        const tipos=item.tipos.flatMap(tipo=>{
          const label=TIPOS_DIVERGENCIA[tipo]; if(!label)return [];
          const g=c?.grupos?.[tipo];
          if(tipo==='sem_produtos_cadastrados' && resumo.semCadastro) return [`Produtos sem cadastro (${resumo.semCadastro})`];
          if(tipo==='sem_pedido' || tipo==='sem_pedido_bonificacao') {
            const sufixo=tipo==='sem_pedido_bonificacao'?' de bonificação':'';
            if(resumo.pedidoUnicoRejeitado && tipo==='sem_pedido') return [resumo.total ? `NF inteira sem pedido (${resumo.total}/${resumo.total})` : 'NF inteira sem pedido (100%; total de itens a conferir)'];
            if(resumo.total && resumo.semPedido===resumo.total && !(c?.grupos?.sem_saldo?.global?.length)) return [`NF inteira sem pedido${sufixo}${resumo.semCompativel?' compatível':''} (${resumo.total}/${resumo.total})`];
            if(g && !g.incerto && c.total) {
              const qtd=g.porComprador[n]?.length||0;
              return qtd?[`Produtos sem pedido${sufixo} (${qtd}/${c.total})`]:[];
            }
            if(resumo.semPedido && resumo.total) return [`Produtos sem pedido${sufixo} (${resumo.semPedido}/${resumo.total})${nomesEmComprador(item.comprador).length>1?' — total da NF':''}`];
            return [`Produtos sem pedido${sufixo} (contagem a conferir)`];
          }
          if(tipo==='custo_preco' && g?.fonte==='confronto e cadastro do produto na execução') {
            const qtd=g.porComprador[n]?.length||0;
            return qtd&&c.total?[`${label} (${qtd}/${c.total})`]:[];
          }
          if(!g)return [label];
          if(g.incerto)return [label+' (atribuição/contagem a conferir)'];
          const qtd=g.porComprador[n]?.length||0;
          return qtd?[`${label} (${qtd}/${c.total})`]:[];
        });
        const numero=crfNumeroRelatorio(item);
        return tipos.length?`NF nº ${numero} - ${tipos.join(' / ')}`:'';
      }).filter(Boolean);
      return linhas.length?`*Divergências - ${nome}*\n${linhas.join('\n')}`:'';
    }).filter(Boolean);
    if(comprador==='__todos__') {
      const pendentes=registrosDoRelatorio().filter(i=>i.tipos.includes('custo_preco')).flatMap(i=>{
        const g=i.crfContagens?.grupos?.custo_preco;
        if(g?.fonte!=='confronto e cadastro do produto na execução'||!g.incerto)return [];
        const itens=g.naoAtribuidos||[];
        return [`NF nº ${crfNumeroRelatorio(i)} - Bloqueio de custo/preço (atribuição a conferir${itens.length?'; '+itens.map(x=>`${x.codigo} - ${x.descricao}`).join('; '):''})`];
      });
      if(pendentes.length)grupos.push('*Bloqueios de custo/preço sem atribuição confirmada*\n'+pendentes.join('\n'));
    }
    return grupos.join('\n\n');
  }

  function alterarTipoDivergencia(nfKey, tipo) {
    if (!Object.hasOwn(TIPOS_DIVERGENCIA, tipo)) return;
    const registros = lerRelatorioDivergencias();
    if (!registros[nfKey]) return;
    registros[nfKey] = { ...registros[nfKey], tipos: [tipo], atualizadoEm: Date.now() };
    gravarRelatorioDivergencias(registros);
  }

  function excluirDivergencia(nfKey) {
    const registros = lerRelatorioDivergencias();
    delete registros[nfKey];
    gravarRelatorioDivergencias(registros);
  }

  function limparRelatorioDivergencias() {
    if (!registrosDoRelatorio().length) return;
    if (!window.confirm('Apagar apenas os registros locais de divergências? Isso não altera o lançamento, o Firebase ou as NFs na Bluesoft.')) return;
    localStorage.setItem(CHAVE_RELATORIO_DIVERGENCIAS, '{}');
    atualizarPainel();
  }

  async function copiarRelatorioWhatsApp() {
    const comprador = painel?.querySelector('[data-rln="relatorio-comprador"]')?.value || '__todos__';
    const texto = textoRelatorioWhatsApp(comprador);
    if (!texto) {
      alertaDoRobo('Nenhuma divergência registrada para este comprador.');
      return;
    }
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(texto);
      else {
        const campo = painel?.querySelector('[data-rln="relatorio-preview"]');
        if (!campo) throw new Error('Campo de cópia indisponível');
        campo.focus(); campo.select();
        if (!document.execCommand('copy')) throw new Error('Cópia não autorizada pelo navegador');
      }
      alertaDoRobo('Resumo copiado! Agora é só colar na conversa do comprador no WhatsApp.');
    } catch {
      alertaDoRobo('Não foi possível copiar automaticamente. Selecione e copie o texto de prévia manualmente.');
    }
  }

  function dadosDaLinha(linha, comprador) {
    const nfKey = nfKeyDaLinha(linha);
    return {
      nfKey,
      linhaId: linha.id || '',
      comprador,
      nota: normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent),
      remetente: normalizarTexto(linha.querySelector('.coluna-remetente')?.textContent),
      cnpj: normalizarTexto(linha.querySelector('.coluna-cpf-cnpj')?.textContent),
      loja: normalizarTexto(linha.querySelector('.coluna-loja')?.textContent),
      valor: normalizarTexto(linha.querySelector('.coluna-valor')?.textContent),
      status: 'pendente',
      detalheStatus: '',
    };
  }

  function obterResumoDaGrade() {
    const linhas = linhasDaConsulta();
    const notas = [];
    const vistos = new Set();
    let aguardandoComprador = 0;
    let semComprador = 0;
    let canceladas = 0;

    for (const linha of linhas) {
      if (estadoDaLinhaConsultaJson(linha).canceladaSefaz) { canceladas++; continue; }
      const comprador = compradorDaLinha(linha);
      if (!comprador.pronto) {
        aguardandoComprador += 1;
        continue;
      }
      if (!comprador.nome) {
        semComprador += 1;
        continue;
      }

      const nota = dadosDaLinha(linha, comprador.nome);
      if (!nota.nfKey || vistos.has(nota.nfKey)) continue;
      vistos.add(nota.nfKey);
      notas.push(nota);
    }

    return {
      totalLinhas: linhas.length,
      notas,
      aguardandoComprador,
      semComprador,
      canceladas,
    };
  }

  function mapearFila() {
    if (paginaAtual() !== 'consulta') {
      alertaDoRobo('O mapeamento deve ser feito na tela principal da consulta de NF-e.');
      return;
    }

    const estadoAtual = lerEstado();
    if (estadoAtual.executando && estadoAtual.indiceAtual < estadoAtual.fila.length) {
      alertaDoRobo('Pause ou conclua a fila atual antes de mapear novamente.');
      return;
    }

    if (!catalogoAtivoCrf()) { alertaDoRobo('Catálogo CRF indisponível ou vencido. Atualize S no Compradores v2.9.0 antes de mapear.'); return; }
    const resumo = obterResumoDaGrade();
    const verificadas = lerNotasVerificadas();
    const notasNovas = resumo.notas.filter((nota) => !verificadas.has(somenteNumeros(nota.nfKey)));
    const jaVerificadasIgnoradas = resumo.notas.length - notasNovas.length;
    const fila = notasNovas.filter(nota => compradorEstaSelecionado(nota.comprador));
    const foraDaSelecao = notasNovas.length - fila.length;

    const detalhes = [
      `${fila.length} nota(s) nova(s) mapeada(s)`,
      jaVerificadasIgnoradas ? `${jaVerificadasIgnoradas} já verificada(s) ignorada(s)` : '',
      foraDaSelecao ? `${foraDaSelecao} fora da seleção ou exclusivamente de compradores ignorados` : '',
      resumo.canceladas ? `${resumo.canceladas} cancelada(s) ignorada(s)` : '',
      resumo.semComprador ? `${resumo.semComprador} sem comprador ignorada(s)` : '',
      resumo.aguardandoComprador ? `${resumo.aguardandoComprador} ainda aguardando a outra extensão` : '',
    ].filter(Boolean).join(' • ');

    salvarEstado({
      ...ESTADO_INICIAL,
      fila,
      modoFila: 'grade',
      etapa: fila.length ? 'fila_mapeada' : 'sem_notas_elegiveis',
      mensagem: detalhes || 'Nenhuma nota com comprador foi encontrada.',
    });
    registrar(detalhes || 'Nenhuma nota com comprador foi encontrada.', fila.length ? 'sucesso' : 'aviso');

    if (!fila.length && resumo.aguardandoComprador) {
      alertaDoRobo(
        'A extensão dos compradores ainda não terminou. Aguarde os nomes aparecerem na última coluna e clique em “Mapear” novamente.',
      );
    }
  }

  // =====================================================
  // FILA JSON DE CHAVES
  // Use Ctrl + F e procure por: FILA JSON DE CHAVES
  //
  // JSON -> chave -> campo Chave NF-e -> Enter -> aguarda consulta ->
  // aguarda comprador -> resolve nfKey -> entrega para o fluxo antigo.
  // =====================================================

  function numeroNfDaChaveAcesso(chave) {
    const limpa = somenteNumeros(chave);
    if (limpa.length !== 44) return '';
    return limpa.slice(25, 34).replace(/^0+(?=\d)/, '');
  }

  function cnpjDaChaveAcesso(chave) {
    const limpa = somenteNumeros(chave);
    return limpa.length === 44 ? limpa.slice(6, 20) : '';
  }

  function normalizarItemJsonChave(item, indice) {
    const objeto = item && typeof item === 'object' && !Array.isArray(item)
      ? item
      : { chaveAcesso: item };

    const chaveAcesso = somenteNumeros(
      objeto.chaveAcesso
      ?? objeto.chave
      ?? objeto.accessKey
      ?? objeto.nfeKey
      ?? '',
    );

    if (chaveAcesso.length !== 44) return null;

    return {
      nfKey: '',
      chaveAcesso,
      chamadoId: normalizarTexto(objeto.chamadoId || ''),
      nota: normalizarTexto(
        objeto.numeroNf
        || objeto.numeroNF
        || objeto.nota
        || numeroNfDaChaveAcesso(chaveAcesso),
      ),
      numeroNfOrigem: normalizarTexto(
        objeto.numeroNf
        || objeto.numeroNF
        || numeroNfDaChaveAcesso(chaveAcesso),
      ),
      fornecedorOrigem: normalizarTexto(objeto.fornecedor || ''),
      representanteOrigem: normalizarTexto(objeto.representante || ''),
      atendenteOrigem: normalizarTexto(objeto.atendente || ''),
      competenciaOrigem: normalizarTexto(objeto.competencia || ''),
      chamadosIdsOrigem: Array.isArray(objeto.chamadosIds)
        ? objeto.chamadosIds.map((id) => normalizarTexto(id)).filter(Boolean)
        : [],
      statusOrigem: normalizarTexto(objeto.status || ''),
      comprador: '',
      remetente: '',
      cnpj: '',
      loja: '',
      valor: '',
      status: 'pendente_pesquisa',
      detalheStatus: `Aguardando pesquisa da chave ${indice + 1}.`,
      origemFila: 'json_chaves',
    };
  }

  function extrairItensDoJsonDeChaves(textoBruto) {
    const texto = String(textoBruto ?? '').trim();
    if (!texto) throw new Error('Cole o JSON copiado do InfraDesk.');

    let candidatos = [];
    let origem = null;

    try {
      origem = JSON.parse(texto);
      if (Array.isArray(origem)) candidatos = origem;
      else if (Array.isArray(origem?.chaves)) candidatos = origem.chaves;
      else if (origem && typeof origem === 'object') candidatos = [origem];
    } catch {
      candidatos = (texto.match(/\d{44}/g) || []).map((chaveAcesso) => ({ chaveAcesso }));
    }

    const vistos = new Set();
    const fila = [];
    let invalidas = 0;
    let duplicadas = 0;

    candidatos.forEach((item, indice) => {
      const pronto = normalizarItemJsonChave(item, indice);
      if (!pronto) {
        invalidas += 1;
        return;
      }
      if (vistos.has(pronto.chaveAcesso)) {
        duplicadas += 1;
        return;
      }
      vistos.add(pronto.chaveAcesso);
      fila.push(pronto);
    });

    return { fila, invalidas, duplicadas, totalRecebido: candidatos.length, origem };
  }

  function modoExecucaoDoJson(origem) {
    const textoModo = normalizarComparacao(
      [
        origem?.modo,
        origem?.acao,
        origem?.modoExecucao,
        origem?.tipo,
      ].filter(Boolean).join(' ')
    );

    // Frases como "Somente consultar — NÃO lançar" têm precedência.
    if (/somente consult|nao lanc|sem lanc/.test(textoModo)) return 'consulta';
    // "Consultar e lançar" é lançamento, não apenas consulta.
    if (/lanc|receber/.test(textoModo)) return 'lancar';
    if (/consult/.test(textoModo)) return 'consulta';

    const seletor = painel?.querySelector(
      '[data-rln="modo-json"]'
    );

    return seletor?.value === 'lancar'
      ? 'lancar'
      : 'consulta';
  }

  function carregarFilaJsonDeChaves(textoBruto) {
    if (paginaAtual() !== 'consulta') {
      alertaDoRobo('A fila JSON deve ser carregada na tela principal da consulta de NF-e.');
      return;
    }

    const estadoAtual = lerEstado();
    if (estadoAtual.executando && estadoAtual.indiceAtual < estadoAtual.fila.length) {
      alertaDoRobo('Termine a fila atual ou use “Limpar controle” antes de carregar outro JSON.');
      return;
    }

    let importacao;
    try {
      importacao = extrairItensDoJsonDeChaves(textoBruto);
    } catch (erro) {
      alertaDoRobo(`Não consegui ler a fila: ${normalizarTexto(erro?.message || erro)}`);
      return;
    }

    if (!importacao.fila.length) {
      alertaDoRobo('Não encontrei nenhuma chave válida de 44 dígitos no conteúdo informado.');
      return;
    }

    const modoExecucao = modoExecucaoDoJson(importacao.origem);
    const verificadas = lerChavesJsonVerificadas(modoExecucao);
    const filaNova = importacao.fila.filter(item => !verificadas.has(item.chaveAcesso));
    const puladasPorMemoria = importacao.fila.length - filaNova.length;
    const detalhes = [
      `${filaNova.length} chave(s) nova(s) carregada(s)`,
      puladasPorMemoria ? `${puladasPorMemoria} já testada(s) ignorada(s) ANTES da pesquisa` : '',
      importacao.duplicadas ? `${importacao.duplicadas} duplicada(s) removida(s)` : '',
      importacao.invalidas ? `${importacao.invalidas} inválida(s) ignorada(s)` : '',
    ].filter(Boolean).join(' • ');

    const nomeModo = modoExecucao === 'consulta'
      ? 'SOMENTE CONSULTA' : 'CONSULTAR E LANÇAR';

    salvarEstado({
      ...ESTADO_INICIAL,
      fila: filaNova,
      modoFila: 'chaves_json',
      modoExecucao,
      etapa: filaNova.length ? 'fila_mapeada' : 'sem_notas_elegiveis',
      mensagem: filaNova.length
        ? `${detalhes}. Modo ${nomeModo}. Clique em “${modoExecucao === 'consulta' ? 'Iniciar consultas' : 'Iniciar fila'}”.`
        : `${detalhes}. Nenhuma nota nova para este modo; nenhuma pesquisa será realizada.`,
    });

    const seletorModo =
      painel?.querySelector('[data-rln="modo-json"]');

    if (seletorModo) {
      seletorModo.value = modoExecucao;
    }

    registrar(
      `${detalhes}. JSON carregado em modo ${nomeModo}.`,
      'sucesso'
    );
  }

  async function colarECarregarFilaJson() {
    if (!navigator.clipboard?.readText) {
      alertaDoRobo('Cole o JSON manualmente na caixa e clique em “Carregar JSON digitado”.');
      return;
    }

    try {
      const texto = await navigator.clipboard.readText();
      const campo = painel?.querySelector('[data-rln="json-fila"]');
      if (campo) campo.value = texto;
      carregarFilaJsonDeChaves(texto);
    } catch (erro) {
      alertaDoRobo(
        `Não consegui ler a área de transferência. Cole o JSON manualmente. Detalhe: ${normalizarTexto(erro?.message || erro)}`,
      );
    }
  }

  // =====================================================
  // MODO JSON CONSULTA — NÃO LANÇA
  // Use Ctrl + F e procure por: MODO JSON CONSULTA
  // =====================================================
  function numeroCargaDaLinhaConsultaJson(linha) {
    if (!linha) return 0;

    const html = String(linha.outerHTML || '');

    const match = html.match(
      /visualizarNotaFiscal\s*\(\s*['"]?(\d+)['"]?\s*,\s*(?:true|false)\s*,\s*(?:true|false)\s*,\s*['"]?(\d+)['"]?/i
    );

    return Number(match?.[2] || 0);
  }

  function estadoDaLinhaConsultaJson(linha) {
    if (!linha) {
      return {
        notaFechada: false,
        canceladaSefaz: false,
        recebimentoConfirmado: false,
        estadoRecebimentoDerivado: 'desconhecido',
        statusRecebimento: '',
      };
    }

    const elementos = Array.from(
      linha.querySelectorAll(
        '[title], img[alt], img[src]'
      )
    );

    const textos = elementos.map((elemento) =>
      normalizarComparacao(
        [
          elemento.getAttribute?.('title'),
          elemento.getAttribute?.('alt'),
          elemento.getAttribute?.('src'),
          elemento.getAttribute?.('normalicon'),
        ].filter(Boolean).join(' ')
      )
    );

    const notaFechada = elementos.some(
      (elemento, indice) => {
        const texto = textos[indice] || '';
        const src = String(
          elemento.getAttribute?.('src') || ''
        );

        return (
          texto.includes('nota fiscal fechada') ||
          /(?:^|\/)lock\.png(?:\?|$)/i.test(src)
        );
      }
    );

    // CANCELADA NA CONSULTA
    // A Bluesoft pode indicar cancelamento sem escrever "SEFAZ".
    // Exemplo real:
    // status_nota_fiscal_cancelada.png / title="Nota fiscal cancelada".
    // Mantemos o nome canceladaSefaz por compatibilidade com o JSON/Firebase
    // já usado pelo robô, mas a detecção abaixo cobre qualquer NF cancelada.
    const canceladaSefaz =
      cancelamentoCacheCrf(nfKeyDaLinha(linha)) || elementos.some((elemento, indice) => {
        const texto = textos[indice] || '';
        const src = String(
          elemento.getAttribute?.('src') ||
          elemento.getAttribute?.('normalicon') ||
          ''
        );

        return (
          (texto.includes('cancelada') && texto.includes('sefaz')) ||
          texto.includes('nota fiscal cancelada') ||
          /status_nota_fiscal_cancelada\.png(?:\?|$)/i.test(src)
        );
      });

    const recebimentoConfirmado =
      notaFechada &&
      !canceladaSefaz;

    let estadoRecebimentoDerivado =
      'pendente';

    if (canceladaSefaz) {
      estadoRecebimentoDerivado =
        'cancelada_sefaz';
    } else if (recebimentoConfirmado) {
      estadoRecebimentoDerivado =
        'recebida';
    }

    let statusRecebimento = '';

    if (notaFechada) {
      statusRecebimento =
        canceladaSefaz
          ? 'Nota fiscal fechada - cancelada na SEFAZ'
          : 'Nota fiscal fechada';
    } else if (canceladaSefaz) {
      statusRecebimento =
        'Cancelada na SEFAZ';
    } else {
      const areaStatus =
        linha.querySelector(
          '[onclick*="alterarStatusDeRecebimento"]'
        );

      const elementoComTitulo =
        areaStatus?.querySelector(
          '[title*="Status do recebimento"]'
        ) ||
        areaStatus?.querySelector('[title]') ||
        areaStatus;

      const titulo = normalizarTexto(
        elementoComTitulo?.getAttribute?.('title') ||
        elementoComTitulo?.getAttribute?.('alt') ||
        areaStatus?.textContent ||
        ''
      );

      const encontrado = titulo.match(
        /Status\s+do\s+recebimento\s*:\s*([^(]+)/i
      );

      statusRecebimento =
        normalizarTexto(
          encontrado?.[1] || titulo
        );
    }

    return {
      notaFechada,
      canceladaSefaz,
      recebimentoConfirmado,
      estadoRecebimentoDerivado,
      statusRecebimento,
    };
  }

  // =====================================================
  // VERIFICACAO PREVIA: JA ESTA RECEBER — ANTES DE LANCAR
  // Nao depende da cor do icone nem da ausencia de "Pendente".
  // Exige a chamada nativa de Status para o nfKey DAQUELA linha.
  // =====================================================
  function linhaDeclaraStatusReceber(linha) {
    if (!linha) return false;
    const nfKeyLinha = somenteNumeros(nfKeyDaLinha(linha));
    if (!nfKeyLinha || estadoDaLinhaConsultaJson(linha).canceladaSefaz) return false;

    const acionadores = Array.from(
      linha.querySelectorAll('[onclick*="alterarStatusDeRecebimento"]')
    );

    return acionadores.some((acionador) => {
      const chamada = String(acionador.getAttribute('onclick') || '')
        .match(/alterarStatusDeRecebimento\s*\(\s*['"]?(\d+)['"]?/i);
      if (!chamada || chamada[1] !== nfKeyLinha) return false;

      const elementos = [acionador, ...acionador.querySelectorAll('[title], [alt]')];
      return elementos.some((elemento) => {
        const titulo = normalizarComparacao(
          elemento.getAttribute('title') || elemento.getAttribute('alt') || ''
        );
        const conteudo = titulo.match(/^status\s+do\s+recebimento\s*:\s*(.*)$/)?.[1] || '';
        if (!conteudo) return false;
        const statusPrincipal = conteudo.split('(')[0].trim();
        if (statusPrincipal !== 'receber') return false;
        const complemento = conteudo.match(/\(\s*([^)]*?)\s*\)/)?.[1];
        // Um segundo status divergente no titulo impede qualquer pulo automatico.
        return complemento === undefined || normalizarComparacao(complemento) === 'receber';
      });
    });
  }

  function linhaCorrespondeAChaveJson(linha, nota) {
    const chave = somenteNumeros(nota?.chaveAcesso);
    if (!linha || chave.length !== 44) return false;

    // Fonte preferida: a chave exata declarada dentro da linha da consulta.
    // NAO concatenamos os digitos do HTML: isso poderia inventar correspondencias.
    const htmlLinha = String(linha.outerHTML || '');
    if (htmlLinha.includes(chave)) return true;
    const chaveExplicita = htmlLinha.match(/(?:exibirChave\s*\(\s*['"]|data-chave=['"])(\d{44})/i)?.[1];
    // Se a linha possui OUTRA chave explicita, jamais aceitar coincidencia
    // de numero/serie/CNPJ como prova de identidade.
    if (chaveExplicita) return chaveExplicita === chave;

    // Alternativa segura para grades que omitem a chave no HTML:
    // confere numero, serie e CNPJ do emitente, todos extraidos da chave de 44 digitos.
    const cnpjEsperado = cnpjDaChaveAcesso(chave);
    const cnpjLinha = somenteNumeros(linha.querySelector('.coluna-cpf-cnpj')?.textContent || '');
    if (!cnpjEsperado || cnpjLinha !== cnpjEsperado) return false;

    const celulaNota = linha.querySelector('.linkNotaFiscal');
    const dados = String(celulaNota?.getAttribute('data-sort-value') || celulaNota?.textContent || '')
      .match(/^\s*(\d+)\s*(?:[|\/\-–—])\s*(\d+)/);
    if (!dados) return false;

    const numeroEsperado = numeroNfDaChaveAcesso(chave);
    const serieEsperada = chave.slice(22, 25);
    return Number(dados[1]) === Number(numeroEsperado)
      && Number(dados[2]) === Number(serieEsperada);
  }

  function pularNotaSeJaReceberNaConsulta(linha) {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota || !linha || estado.modoExecucao === 'consulta') return false;

    const nfKey = somenteNumeros(nfKeyDaLinha(linha));
    if (!nfKey) return false;

    // O nfKey sozinho e suficiente na fila mapeada, que ja tem identidade.
    // No JSON o resultado deve pertencer a chave buscada, nunca a uma linha antiga.
    const identidadeConfere = estado.modoFila === 'chaves_json'
      ? linhaCorrespondeAChaveJson(linha, nota)
      : nfKey === somenteNumeros(nota.nfKey);
    if (!identidadeConfere || !linhaDeclaraStatusReceber(linha)) return false;

    const numero = normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent || '')
      || nota.nota || nfKey;
    const mensagem = `NF ${numero} ja esta com status Receber na consulta da Bluesoft. `
      + 'Lancamento dispensado; seguindo para a proxima nota.';

    // Captura o nfKey da linha antes de finalizar: isso alimenta tambem a
    // memoria de Verificadas e a memoria JSON (44 digitos) sem abrir a NF.
    const atualizado = atualizarNotaAtual((item) => ({
      ...item,
      nfKey,
      nota: numero,
      status: 'ignorada',
      detalheStatus: mensagem,
      statusRecebimentoJaExistente: 'Receber',
    }));
    const registro = notaAtual(atualizado);
    // Sincronizacao secundaria: nunca impede o proximo item se Firebase falhar.
    gravarStatusRecebimentoFirebaseDiscretamente(registro, 'Receber');
    finalizarNotaAtual('ignorada', mensagem);
    return true;
  }

  function montarDadosConsultaJsonFirebase(
    nota,
    linha,
    nfKey
  ) {
    // IMPORTANTE: captura tudo da linha AGORA.
    // A próxima consulta poderá substituir a grade enquanto o Firebase grava.
    const chaveAcesso =
      somenteNumeros(nota?.chaveAcesso);

    const numeroCarga =
      numeroCargaDaLinhaConsultaJson(linha);

    const estadoLinha =
      estadoDaLinhaConsultaJson(linha);

    const agora =
      Date.now();

    const estadoDerivado =
      estadoLinha.estadoRecebimentoDerivado === 'pendente' &&
      numeroCarga > 0
        ? 'carga_gerada'
        : estadoLinha.estadoRecebimentoDerivado;

    const dados = {
      nfKey:
        somenteNumeros(nfKey),

      numeroCarga,
      temCarga:
        numeroCarga > 0,

      notaFechada:
        Boolean(estadoLinha.notaFechada),

      canceladaSefaz:
        Boolean(estadoLinha.canceladaSefaz),

      recebimentoConfirmado:
        Boolean(
          estadoLinha.recebimentoConfirmado
        ),

      recebimentoComCargaConfirmada:
        Boolean(
          estadoLinha.recebimentoConfirmado &&
          numeroCarga > 0
        ),

      estadoRecebimentoDerivado:
        estadoDerivado,

      estadoBluesoftVerificadoEmMs:
        agora,

      cargaVerificadaEmMs:
        agora,

      cargaLidaNaLinhaEmMs:
        agora,

      metadadosLinhaAtualizadosEmMs:
        agora,

      origemStatusRecebimento:
        'robo_consulta_json',

      cargaOrigem:
        'robo_consulta_json',

      estadoBluesoftSchema: 2,
      cargaSchema: 2,
    };

    if (chaveAcesso.length === 44) {
      dados.chaveAcesso =
        chaveAcesso;
    }

    if (estadoLinha.statusRecebimento) {
      dados.statusRecebimento =
        estadoLinha.statusRecebimento;
    }

    return dados;
  }

  async function gravarResultadoConsultaJsonFirebase(
    dados
  ) {
    if (!dados?.nfKey) {
      throw new Error(
        'Consulta sem nfKey para gravar no Firebase.'
      );
    }

    const db =
      await obterFirestoreStatus();

    let ultimoErro = null;

    for (let tentativa = 1; tentativa <= 2; tentativa++) {
      try {
        await db
          .collection(
            FIREBASE_STATUS_COLECAO
          )
          .doc(dados.nfKey)
          .set(
            dados,
            { merge: true }
          );

        return dados;
      } catch (erro) {
        ultimoErro = erro;

        if (tentativa < 2) {
          await new Promise(
            (resolve) =>
              window.setTimeout(resolve, 500)
          );
        }
      }
    }

    throw ultimoErro ||
      new Error(
        'Falha ao gravar a consulta no Firebase.'
      );
  }

  function finalizarConsultaJsonAtual(
    status,
    motivo,
    extras = {}
  ) {
    const estadoAntes =
      lerEstado();

    const atual =
      notaAtual(estadoAntes);

    if (!atual) return null;

    // Consulta fica em memória de 44 dígitos separada do lançamento.
    // Falhas técnicas continuam elegíveis para nova tentativa.
    if (status === 'nao_encontrada') {
      marcarChaveJsonVerificada(atual.chaveAcesso, 'consulta');
    }
    const fila =
      estadoAntes.fila.map(
        (nota, indice) =>
          indice === estadoAntes.indiceAtual
            ? {
                ...nota,
                ...extras,
                status,
                detalheStatus:
                  normalizarTexto(motivo),
                consultadaEm:
                  new Date().toISOString(),
              }
            : nota
      );

    const proximoIndice =
      estadoAntes.indiceAtual + 1;

    const terminou =
      proximoIndice >= fila.length;

    salvarEstado({
      ...estadoAntes,
      fila,
      indiceAtual: proximoIndice,
      nfKeyAtual: '',
      aberturaSolicitadaEm: 0,
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      ultimaTela: '',
      alertaSistema: '',
      alertaEm: '',
      pesquisaChaveIniciadaEm: 0,
      pesquisaChaveEnterEm: 0,
      pesquisaChaveResultadoEm: 0,
      pesquisaChaveAssinaturaInicial: '',
      pesquisaChaveSemCompradorDesde: 0,
      etapa:
        terminou
          ? 'fila_concluida'
          : 'proxima_nota',
      mensagem:
        terminou
          ? `Consultas concluídas. Último resultado: ${status}.`
          : `${motivo} Consultando a próxima chave.`,
      executando:
        !terminou,
      pausado:
        false,
    });

    const tipoRegistro =
      status === 'consultada'
        ? 'sucesso'
        : (
            status === 'nao_encontrada'
              ? 'aviso'
              : 'erro'
          );

    registrar(
      `${atual.nota || atual.chaveAcesso}: ${motivo}`,
      tipoRegistro
    );

    return {
      terminou,
      nota: atual,
    };
  }

  function processarResultadoConsultaJson(
    linha,
    nfKey
  ) {
    const estado =
      lerEstado();

    const nota =
      notaAtual(estado);

    if (
      !nota ||
      estado.modoExecucao !== 'consulta' ||
      estado.etapa === 'registrando_consulta_json'
    ) {
      return;
    }

    const atualizado = atualizarNotaAtual(
      (item) => ({
        ...item,
        nfKey:
          somenteNumeros(nfKey),
        nota:
          normalizarTexto(
            linha.querySelector(
              '.linkNotaFiscal'
            )?.textContent
          ) || item.nota,
        remetente:
          normalizarTexto(
            linha.querySelector(
              '.coluna-remetente'
            )?.textContent
          ) || item.remetente,
        cnpj:
          normalizarTexto(
            linha.querySelector(
              '.coluna-cpf-cnpj'
            )?.textContent
          ) || item.cnpj,
        status:
          'resultado_encontrado',
        detalheStatus:
          'NF localizada. Espera de 1 segundo concluída; registrando e seguindo.',
      })
    );

    salvarEstado({
      ...atualizado,
      etapa:
        'registrando_consulta_json',
      mensagem:
        `NF ${nota.nota || numeroNfDaChaveAcesso(nota.chaveAcesso)} localizada. ` +
        'Registrando resultado e liberando a próxima consulta.',
    });

    const notaAtualizada =
      notaAtual(lerEstado());

    // Tira uma fotografia dos dados antes de mudar a pesquisa.
    const dados =
      montarDadosConsultaJsonFirebase(
        notaAtualizada,
        linha,
        nfKey
      );

    const descricao =
      dados.canceladaSefaz
        ? 'Cancelada SEFAZ'
        : (
            dados.recebimentoConfirmado
              ? (
                  dados.numeroCarga > 0
                    ? `Recebida/fechada • carga ${dados.numeroCarga}`
                    : 'Recebida/fechada • sem carga'
                )
              : (
                  dados.numeroCarga > 0
                    ? `Carga ${dados.numeroCarga} • ainda não fechada`
                    : 'Sem carga • ainda não fechada'
                )
          );

    // Firebase em segundo plano:
    // a consulta da próxima chave NÃO espera a rede.
    gravarResultadoConsultaJsonFirebase(
      dados
    )
      .then(() => {
        marcarChaveJsonVerificada(notaAtualizada.chaveAcesso, 'consulta');
        console.info(
          '[Robô Lançador] Consulta JSON gravada no Firebase:',
          dados.nfKey,
          dados.chaveAcesso || '',
          descricao
        );
      })
      .catch((erro) => {
        console.warn(
          '[Robô Lançador] Consulta JSON: Firebase falhou após as tentativas; a chave poderá ser consultada novamente:',
          dados.nfKey,
          normalizarTexto(
            erro?.message || erro
          )
        );
      });

    finalizarConsultaJsonAtual(
      'consultada',
      `Consulta concluída: ${descricao}. Firebase enviado em segundo plano.`,
      {
        nfKey:
          somenteNumeros(nfKey),

        numeroCargaConsulta:
          Number(dados.numeroCarga || 0),

        notaFechadaConsulta:
          Boolean(dados.notaFechada),

        canceladaSefazConsulta:
          Boolean(dados.canceladaSefaz),

        recebimentoConfirmadoConsulta:
          Boolean(
            dados.recebimentoConfirmado
          ),

        estadoRecebimentoConsulta:
          dados.estadoRecebimentoDerivado ||
          '',
      }
    );

    // Como já esperamos 1 segundo depois de achar a NF,
    // a próxima consulta começa praticamente agora.
    agendarPulsoConsultaJson(30);
  }

  function assinaturaResultadoDaConsulta() {
    const linhas = linhasBrutasDaConsulta().map((linha) => {
      const nfKey = nfKeyDaLinha(linha);
      const nota = normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent || '');
      const cnpj = somenteNumeros(linha.querySelector('.coluna-cpf-cnpj')?.textContent || '');
      return `${nfKey}:${nota}:${cnpj}`;
    }).join('|');

    const textoResultado = normalizarTexto(
      document.querySelector('#resultado')?.innerText || '',
    ).slice(0, 1000);

    return `${linhas}||${textoResultado}`;
  }

  function resultadoDaConsultaInformaNenhumaNota() {
    const texto = normalizarComparacao(document.querySelector('#resultado')?.innerText || '');
    if (!texto) return false;

    return [
      'nenhuma nota fiscal encontrada',
      'nenhuma nota encontrada',
      'nenhum registro encontrado',
      'nenhum resultado encontrado',
      'nao foram encontradas notas',
      'nao foi encontrada nenhuma nota',
    ].some((sinal) => texto.includes(sinal));
  }

  function localizarLinhaDaChavePesquisada(nota, estado = lerEstado()) {
    const chave = somenteNumeros(nota?.chaveAcesso);
    const numeroEsperado = somenteNumeros(
      nota?.numeroNfOrigem || nota?.nota || numeroNfDaChaveAcesso(chave),
    ).replace(/^0+(?=\d)/, '');
    const cnpjEsperado = cnpjDaChaveAcesso(chave);

    const linhas = linhasBrutasDaConsulta();

    // 1) Melhor cenário: a própria chave de 44 dígitos está presente
    // em algum atributo/texto/HTML da linha retornada.
    const porChaveExata = linhas.filter((linha) => {
      const htmlNumerico = somenteNumeros(linha.outerHTML || '');
      const textoNumerico = somenteNumeros(linha.textContent || '');
      return Boolean(
        chave
        && (htmlNumerico.includes(chave) || textoNumerico.includes(chave))
      );
    });

    if (porChaveExata.length === 1) {
      return {
        linha: porChaveExata[0],
        quantidadeCorrespondentes: 1,
        totalLinhas: linhas.length,
        criterio: 'chave_exata',
      };
    }

    // 2) Compatibilidade com o código anterior: confere o número da NF
    // e o CNPJ que vêm codificados na própria chave.
    const porNumeroCnpj = linhas.filter((linha) => {
      const numeroLinha = somenteNumeros(
        linha.querySelector('.linkNotaFiscal')?.textContent || '',
      ).replace(/^0+(?=\d)/, '');

      const cnpjLinha = somenteNumeros(
        linha.querySelector('.coluna-cpf-cnpj')?.textContent || '',
      );

      const numeroConfere = numeroEsperado ? numeroLinha === numeroEsperado : true;
      const cnpjConfere = cnpjEsperado ? cnpjLinha.includes(cnpjEsperado) : true;

      return numeroConfere && cnpjConfere;
    });

    if (porNumeroCnpj.length === 1) {
      return {
        linha: porNumeroCnpj[0],
        quantidadeCorrespondentes: 1,
        totalLinhas: linhas.length,
        criterio: 'numero_cnpj',
      };
    }

    // 3) REGRA IMPORTANTE PARA A PESQUISA POR CHAVE:
    // se a consulta realmente mudou DEPOIS do Enter e há somente UMA linha,
    // usamos essa linha. Como o filtro enviado foi uma chave NF-e exata,
    // uma única linha nova é o próprio resultado da pesquisa.
    //
    // Isso corrige o caso em que a Bluesoft mostra a NF na tela, mas as
    // classes .linkNotaFiscal/.coluna-cpf-cnpj ainda não estão completas.
    const assinaturaAtual = assinaturaResultadoDaConsulta();
    const assinaturaInicial = String(estado?.pesquisaChaveAssinaturaInicial || '');
    const resultadoMudou = Boolean(
      assinaturaInicial
      && assinaturaAtual
      && assinaturaAtual !== assinaturaInicial
    );

    if (resultadoMudou && linhas.length === 1) {
      return {
        linha: linhas[0],
        quantidadeCorrespondentes: 1,
        totalLinhas: 1,
        criterio: 'unica_linha_apos_pesquisa',
      };
    }

    return {
      linha: null,
      quantidadeCorrespondentes: Math.max(
        porChaveExata.length,
        porNumeroCnpj.length,
      ),
      totalLinhas: linhas.length,
      criterio: '',
    };
  }

  function dispararColagemEEnterNoCampoChave(campo, chave) {
    campo.focus();

    try {
      if (typeof DataTransfer === 'function' && typeof ClipboardEvent === 'function') {
        const transferencia = new DataTransfer();
        transferencia.setData('text/plain', chave);
        campo.dispatchEvent(new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: transferencia,
        }));
      }
    } catch {
      // Continua pela atribuição direta.
    }

    try {
      const descritor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      if (descritor?.set) descritor.set.call(campo, chave);
      else campo.value = chave;
    } catch {
      campo.value = chave;
    }

    campo.dispatchEvent(new Event('input', { bubbles: true }));
    campo.dispatchEvent(new Event('change', { bubbles: true }));

    try {
      campo.setSelectionRange(chave.length, chave.length);
    } catch {
      // Sem impacto.
    }

    const dadosEnter = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    };

    campo.dispatchEvent(new KeyboardEvent('keydown', dadosEnter));
    campo.dispatchEvent(new KeyboardEvent('keypress', dadosEnter));
    campo.dispatchEvent(new KeyboardEvent('keyup', dadosEnter));
  }

  function notaAtualPrecisaPesquisaPorChave(estado = lerEstado()) {
    const nota = notaAtual(estado);
    return Boolean(
      nota
      && estado.modoFila === 'chaves_json'
      && somenteNumeros(nota.chaveAcesso).length === 44
      && !somenteNumeros(nota.nfKey),
    );
  }

  // =====================================================
  // CONSULTA_RAPIDA_JSON
  // Pulso exclusivo do modo consulta. Não altera o ritmo do lançador.
  // =====================================================
  function agendarPulsoConsultaJson(atrasoMs = INTERVALO_PULSO_CONSULTA_JSON) {
    if (timerConsultaRapidaJson) {
      window.clearTimeout(timerConsultaRapidaJson);
    }

    timerConsultaRapidaJson = window.setTimeout(() => {
      timerConsultaRapidaJson = null;

      const estado = lerEstado();

      if (
        paginaAtual() !== 'consulta' ||
        !estado.executando ||
        estado.pausado ||
        estado.modoFila !== 'chaves_json' ||
        estado.modoExecucao !== 'consulta' ||
        estado.indiceAtual >= estado.fila.length
      ) {
        return;
      }

      // Chama apenas a parte da pesquisa.
      // Assim não precisamos esperar o monitor geral de 700 ms.
      acompanharPesquisaDaChaveAtual();
    }, Math.max(20, Number(atrasoMs || 0)));
  }

  function iniciarPesquisaDaChaveAtual() {
    if (paginaAtual() !== 'consulta') return;

    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    const chave = somenteNumeros(nota.chaveAcesso);
    if (chave.length === 44 && lerChavesJsonVerificadas(estado.modoExecucao).has(chave)) {
      if (estado.modoExecucao === 'consulta') {
        finalizarConsultaJsonAtual('ignorada', 'Chave já consultada anteriormente: pesquisa dispensada.');
        agendarPulsoConsultaJson(30);
      } else {
        finalizarNotaAtual('ignorada', 'Chave já testada anteriormente no lançamento: pesquisa dispensada.');
      }
      return;
    }
    if (chave.length !== 44) {
      ignorarProblemaOuPausar('Item do JSON sem chave válida de 44 dígitos.');
      return;
    }

    const campo = document.querySelector('input[name="chave"]');
    if (!campo) {
      falharEtapa('pesquisar_chave', 'Não encontrei o campo “Chave NF-e” na tela de consulta.');
      return;
    }

    const assinaturaInicial = assinaturaResultadoDaConsulta();

    salvarEstado({
      ...estado,
      etapa: 'pesquisando_chave',
      pesquisaChaveIniciadaEm: Date.now(),
      pesquisaChaveEnterEm: 0,
      pesquisaChaveResultadoEm: 0,
      pesquisaChaveAssinaturaInicial: assinaturaInicial,
      pesquisaChaveSemCompradorDesde: 0,
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      mensagem: `Pesquisando chave ${estado.indiceAtual + 1}/${estado.fila.length}: ${chave}`,
    });

    atualizarNotaAtual((item) => ({
      ...item,
      status: 'pesquisando_chave',
      detalheStatus: 'Chave enviada à consulta; aguardando o resultado.',
    }));

    registrar(
      `Pesquisando chave ${estado.indiceAtual + 1}/${estado.fila.length} — NF ${nota.nota || numeroNfDaChaveAcesso(chave)}.`,
      'info',
    );

    window.setTimeout(() => {
      if (paginaAtual() !== 'consulta') return;
      const atual = lerEstado();
      if (!atual.executando || atual.pausado || atual.etapa !== 'pesquisando_chave') return;

      dispararColagemEEnterNoCampoChave(campo, chave);

      // O relógio da trava começa exatamente depois do Enter.
      const depoisDoEnter = lerEstado();
      if (!depoisDoEnter.executando || depoisDoEnter.pausado) return;

      salvarEstado({
        ...depoisDoEnter,
        pesquisaChaveEnterEm: Date.now(),
        mensagem: `Enter enviado para a chave ${chave}. Aguardando até ${Math.round((depoisDoEnter.modoExecucao === 'consulta' ? TEMPO_MAXIMO_PESQUISA_CHAVE : TEMPO_MAXIMO_PESQUISA_CHAVE_LANCAR) / 1000)} segundos pelo resultado...`,
      });

      // Consulta rápida: verifica a resposta a cada ~100 ms.
      agendarPulsoConsultaJson(80);
    }, 90);
  }

  function concluirResolucaoDaChave(linha, comprador) {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    const dados = dadosDaLinha(linha, comprador.nome);
    const nfKey = somenteNumeros(dados.nfKey);

    if (!nfKey) {
      falharEtapa('pesquisar_chave', 'A linha apareceu, mas não consegui obter o nfKey interno da Bluesoft.');
      return;
    }

    if (estado.modoExecucao === 'lancar' && !catalogoAtivoCrf()) return; // reavaliado pelo monitor
    if (estado.modoExecucao === 'lancar' && !compradorEstaSelecionado(comprador.nome)) {
      atualizarNotaAtual(item => ({
        ...item, ...dados,
        chaveAcesso: somenteNumeros(item.chaveAcesso),
        status: 'ignorada',
        detalheStatus: 'Comprador não selecionado para lançamento.',
      }));
      finalizarNotaAtual('ignorada',
        `NF ${dados.nota || nota.nota || nfKey} ignorada: comprador ${comprador.nome} não selecionado.`,
        { marcarVerificada: false });
      return;
    }

    const atualizado = atualizarNotaAtual((item) => ({
      ...item,
      ...dados,
      chaveAcesso: somenteNumeros(item.chaveAcesso),
      fornecedorOrigem: item.fornecedorOrigem || dados.remetente || '',
      status: 'pendente',
      detalheStatus: 'Chave localizada e comprador computado. Pronta para abrir.',
    }));

    salvarEstado({
      ...atualizado,
      etapa: 'proxima_nota',
      pesquisaChaveIniciadaEm: 0,
      pesquisaChaveEnterEm: 0,
      pesquisaChaveResultadoEm: 0,
      pesquisaChaveAssinaturaInicial: '',
      pesquisaChaveSemCompradorDesde: 0,
      mensagem: `Chave localizada: NF ${dados.nota || nota.nota || nfKey} — comprador ${comprador.nome}. Abrindo o lançamento.`,
    });

    registrar(
      `Chave localizada: NF ${dados.nota || nota.nota || nfKey}; comprador ${comprador.nome}.`,
      'sucesso',
    );
  }

  function acompanharPesquisaDaChaveAtual() {
    if (paginaAtual() !== 'consulta') return;

    let estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    const chave = somenteNumeros(nota.chaveAcesso);
    const iniciadaEm = Number(estado.pesquisaChaveIniciadaEm || 0);
    const enterEm = Number(estado.pesquisaChaveEnterEm || 0);

    if (!iniciadaEm) {
      iniciarPesquisaDaChaveAtual();
      return;
    }

    // Ainda não terminou de disparar colagem + Enter.
    if (!enterEm) return;

    const decorridoAposEnter = Date.now() - enterEm;
    const tempoMaximoPesquisa = estado.modoExecucao === 'consulta'
      ? TEMPO_MAXIMO_PESQUISA_CHAVE
      : TEMPO_MAXIMO_PESQUISA_CHAVE_LANCAR;
    const localizacao = localizarLinhaDaChavePesquisada(nota, estado);

    // =====================================================
    // TRAVA DA PESQUISA APÓS O ENTER
    // CTRL + F: TRAVA DA PESQUISA APÓS O ENTER
    //
    // Os 5 segundos servem SOMENTE para esperar o resultado aparecer.
    // Assim que uma linha da pesquisa é reconhecida, o cronômetro deixa
    // de ter poder para abortar esta nota.
    // =====================================================
    if (!localizacao.linha) {
      // A Bluesoft às vezes responde explicitamente "nenhuma nota" antes do prazo.
      // Só confiamos nessa mensagem se a área de resultados MUDOU após o Enter,
      // não há carregamento e a resposta estável persistiu por pelo menos 650ms.
      // Isso impede aproveitar, por engano, um "nenhuma nota" da chave anterior.
      const assinaturaNova = assinaturaResultadoDaConsulta();
      const assinaturaAnterior = String(estado.pesquisaChaveAssinaturaInicial || '');
      const respostaVaziaNova = Boolean(
        assinaturaAnterior && assinaturaNova !== assinaturaAnterior
        && resultadoDaConsultaInformaNenhumaNota()
        && !carregamentoVisivel()
      );
      if (respostaVaziaNova && ficouEstavel(
        `pesquisa-vazia:${chave}`, assinaturaNova, TEMPO_MINIMO_RESPOSTA_VAZIA_ESTAVEL
      )) {
        const motivo = `A consulta respondeu que não encontrou a chave ${chave}. Indo para a próxima sem esperar o prazo completo.`;
        if (estado.modoExecucao === 'consulta') {
          finalizarConsultaJsonAtual('nao_encontrada', motivo);
          agendarPulsoConsultaJson(30);
        } else {
          ignorarProblemaOuPausar(motivo, { marcarVerificada: false });
        }
        return;
      }
      if (decorridoAposEnter < tempoMaximoPesquisa) {
        if (estado.modoExecucao === 'consulta') {
          const restante =
            tempoMaximoPesquisa -
            decorridoAposEnter;

          agendarPulsoConsultaJson(
            Math.min(
              INTERVALO_PULSO_CONSULTA_JSON,
              Math.max(20, restante)
            )
          );
        }

        return;
      }

      if (estado.modoExecucao === 'consulta') {
        finalizarConsultaJsonAtual(
          'nao_encontrada',
          `A chave ${chave} não retornou nenhuma NF identificável em 5 segundos.`
        );

        // Próxima chave praticamente imediatamente.
        agendarPulsoConsultaJson(30);
      } else {
        ignorarProblemaOuPausar(
          `A chave ${chave} não retornou nenhuma NF identificável em ${Math.round(tempoMaximoPesquisa / 1000)} segundos após o Enter. Sem lançamento confirmado.`,
          { marcarVerificada: false },
        );
      }
      return;
    }

    // A PESQUISA APARECEU. Grava essa informação imediatamente.
    // Mesmo que comprador, ícone ou nfKey ainda estejam sendo montados,
    // esta nota não poderá mais ser descartada pelo limite dos 5 segundos.
    if (!Number(estado.pesquisaChaveResultadoEm || 0)) {
      estado = salvarEstado({
        ...estado,
        pesquisaChaveResultadoEm: Date.now(),
        mensagem:
          estado.modoExecucao === 'consulta'
            ? `Pesquisa concluída para a chave ${chave}. Aguardando a linha estabilizar para registrar a consulta...`
            : `Pesquisa concluída para a chave ${chave}. Aguardando os dados da NF ficarem prontos para lançar...`,
      });

      atualizarNotaAtual((item) => ({
        ...item,
        status: 'resultado_encontrado',
        detalheStatus: `Resultado reconhecido pelo critério ${localizacao.criterio || 'linha da pesquisa'}.`,
      }));

      registrar(
        `Resultado da pesquisa encontrado para ${chave}. Critério: ${localizacao.criterio || 'linha retornada'}.`,
        'sucesso',
      );

      // Modo consulta: não espera o monitor de 700ms.
      // Volta exatamente quando completar ~1s desde que a linha apareceu.
      if (estado.modoExecucao === 'consulta') {
        agendarPulsoConsultaJson(
          TEMPO_APOS_ENCONTRAR_CONSULTA_JSON
        );
      }

      return;
    }

    const linha = localizacao.linha;

    // No modo CONSULTA não ficamos presos no spinner da Bluesoft.
    // A linha já foi identificada; damos 1s e lemos o que estiver nela.
    if (
      estado.modoExecucao !== 'consulta' &&
      carregamentoVisivel()
    ) {
      return;
    }

    const nfKey = nfKeyDaLinha(linha);

    // nfKey ainda não foi colocado no DOM.
    if (!nfKey) {
      const resultadoEm =
        Number(
          estado.pesquisaChaveResultadoEm || 0
        );

      if (estado.modoExecucao === 'consulta') {
        const desdeResultado =
          resultadoEm
            ? Date.now() - resultadoEm
            : 0;

        if (
          desdeResultado <
          TEMPO_MAXIMO_NFKEY_CONSULTA_JSON
        ) {
          agendarPulsoConsultaJson(
            Math.min(
              INTERVALO_PULSO_CONSULTA_JSON,
              TEMPO_MAXIMO_NFKEY_CONSULTA_JSON -
                desdeResultado
            )
          );
          return;
        }

        finalizarConsultaJsonAtual(
          'erro_consulta',
          `A NF da chave ${chave} apareceu, mas o nfKey interno da Bluesoft não ficou disponível após 1 segundo.`
        );

        agendarPulsoConsultaJson(30);
        return;
      }

      salvarEstado({
        ...estado,
        mensagem:
          `NF da chave ${chave} já apareceu. Aguardando o identificador interno da Bluesoft...`,
      });
      return;
    }

    // MODO JSON CONSULTA:
    // não espera comprador, não exige botão de lançamento e não abre janela.
    if (
      estado.modoExecucao === 'consulta'
    ) {
      const resultadoEm =
        Number(
          estado.pesquisaChaveResultadoEm || 0
        );

      if (resultadoEm) {
        const decorrido =
          Date.now() - resultadoEm;

        if (
          decorrido <
          TEMPO_APOS_ENCONTRAR_CONSULTA_JSON
        ) {
          agendarPulsoConsultaJson(
            Math.max(
              20,
              TEMPO_APOS_ENCONTRAR_CONSULTA_JSON -
                decorrido
            )
          );

          return;
        }
      }

      processarResultadoConsultaJson(
        linha,
        nfKey
      );

      return;
    }

    // CANCELADA ANTES DE LANÇAR — MODO JSON "CONSULTAR E LANÇAR"
    // A linha já apareceu e o nfKey já existe. Antes de esperar comprador,
    // botão ou abrir qualquer janela, verificamos o status da própria consulta.
    if (estadoDaLinhaConsultaJson(linha).canceladaSefaz) {
      atualizarNotaAtual((item) => ({
        ...item,
        nfKey: somenteNumeros(nfKey),
        nota: normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent) || item.nota,
        status: 'abortada',
        detalheStatus: 'Nota fiscal cancelada detectada na consulta. Nenhuma tentativa de lançamento foi feita.',
      }));

      finalizarNotaAtual(
        'abortada',
        `NF ${normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent) || nota.nota || nfKey} está cancelada na consulta da Bluesoft. Abortada antes de tentar lançar.`,
        { cancelamentoConfirmado: true },
      );
      return;
    }

    // JSON CONSULTAR E LANCAR: antes de esperar comprador e abrir janela,
    // consulta o Status da NF retornada. Se ja esta Receber, pula imediatamente.
    if (pularNotaSeJaReceberNaConsulta(linha)) return;

    if (lerNotasVerificadas().has(somenteNumeros(nfKey))) {
      atualizarNotaAtual((item) => ({
        ...item,
        nfKey: somenteNumeros(nfKey),
        status: 'ignorada',
        detalheStatus: 'Nota já estava na memória de verificadas.',
      }));

      finalizarNotaAtual(
        'ignorada',
        `A chave ${chave} já corresponde a uma nota verificada pelo robô. Pulando.`,
      );
      return;
    }

    // O ícone pode surgir alguns instantes depois da linha.
    // Como a pesquisa já foi encontrada, aguardamos em vez de pular.
    const icone = iconeNotaDaLinha(linha);
    if (!icone) {
      salvarEstado({
        ...estado,
        mensagem: `NF ${nota.nota || numeroNfDaChaveAcesso(chave)} encontrada. Aguardando o botão de lançamento ficar disponível...`,
      });
      return;
    }

    const comprador = compradorDaLinha(linha);

    if (!comprador.pronto) {
      if (estado.etapa !== 'aguardando_comprador_chave') {
        const atualizado = atualizarNotaAtual((item) => ({
          ...item,
          nfKey: somenteNumeros(nfKey),
          status: 'aguardando_comprador',
          detalheStatus: 'NF localizada; aguardando a extensão terminar a coluna de comprador.',
        }));

        estado = salvarEstado({
          ...atualizado,
          etapa: 'aguardando_comprador_chave',
          mensagem: `NF localizada. Aguardando o comprador da chave ${chave}.`,
        });

        registrar(
          `NF ${nota.nota || numeroNfDaChaveAcesso(chave)} localizada; aguardando comprador.`,
          'info',
        );
      }

      // Mantemos uma proteção específica do comprador (60 s), separada
      // completamente dos 5 segundos usados só para encontrar a pesquisa.
      const resultadoEm = Number(estado.pesquisaChaveResultadoEm || iniciadaEm);
      if (Date.now() - resultadoEm >= TEMPO_MAXIMO_COMPRADOR_CHAVE) {
        falharEtapa(
          'pesquisar_chave',
          `A NF apareceu, mas o comprador não terminou de ser computado em ${Math.round(TEMPO_MAXIMO_COMPRADOR_CHAVE / 1000)} segundos.`,
        );
      }
      return;
    }

    if (!comprador.nome) {
      // ESPERA EXTRA COMPRADOR JSON
      // Às vezes a extensão sinaliza "pronto" antes de conseguir obter o nome
      // de uma NF que ainda não consta no Firebase. Não pule imediatamente.
      const agora = Date.now();
      const primeiroSemNome = Number(estado.pesquisaChaveSemCompradorDesde || 0);
      if (!primeiroSemNome) {
        const atualizado = atualizarNotaAtual((item) => ({
          ...item,
          nfKey: somenteNumeros(nfKey),
          status: 'aguardando_comprador',
          detalheStatus: 'Coluna pronta, mas sem nome. Aguardando mais 12 segundos para o comprador aparecer.',
        }));
        salvarEstado({
          ...atualizado,
          etapa: 'aguardando_comprador_chave',
          pesquisaChaveSemCompradorDesde: agora,
          mensagem: `NF localizada, mas sem comprador. Aguardando até 12 segundos adicionais: ${chave}.`,
        });
        return;
      }

      const restantes = TEMPO_EXTRA_SEM_COMPRADOR_CHAVE - (agora - primeiroSemNome);
      if (restantes > 0) {
        const segundos = Math.ceil(restantes / 1000);
        const mensagem = `NF localizada, aguardando comprador (${segundos} s restantes). Assim que aparecer, será lançada.`;
        if (estado.mensagem !== mensagem) {
          salvarEstado({ ...estado, mensagem });
        }
        return;
      }

      atualizarNotaAtual((item) => ({
        ...item,
        nfKey: somenteNumeros(nfKey),
        nota: normalizarTexto(linha.querySelector('.linkNotaFiscal')?.textContent) || item.nota,
        status: 'ignorada',
        detalheStatus: 'Sem comprador após 12 segundos adicionais. Liberada para uma nova tentativa futura.',
      }));

      ignorarProblemaOuPausar(
        `A chave ${chave} foi localizada, mas o comprador não apareceu após ${Math.round(TEMPO_EXTRA_SEM_COMPRADOR_CHAVE / 1000)} segundos extras. Sem recebimento confirmado.`,
        { marcarVerificada: false },
      );
      return;
    }

    // A partir daqui volta integralmente para o fluxo antigo:
    // resolve nfKey/comprador -> abrirNotaAtual() -> recebimento.
    concluirResolucaoDaChave(linha, comprador);
  }

  function prepararOuAbrirNotaAtual() {
    const estado = lerEstado();

    if (
      estado.modoFila === 'chaves_json' &&
      estado.modoExecucao === 'consulta'
    ) {
      iniciarPesquisaDaChaveAtual();
      return;
    }

    if (notaAtualPrecisaPesquisaPorChave(estado)) {
      iniciarPesquisaDaChaveAtual();
      return;
    }

    abrirNotaAtual();
  }

  function linhaPeloNfKey(nfKey) {
    return linhasDaConsulta().find((linha) => nfKeyDaLinha(linha) === String(nfKey)) || null;
  }

  function atualizarMarcacoesDaGrade(estado = lerEstado()) {
    if (paginaAtual() !== 'consulta') return;
    const mapa = new Map(estado.fila.map((nota, indice) => [String(nota.nfKey), { nota, indice }]));
    const verificadas = lerNotasVerificadas();
    const classesControle = ['rln-mapeada', 'rln-atual', 'rln-concluida', 'rln-abortada', 'rln-ignorada', 'rln-verificada'];

    for (const linha of linhasDaConsulta()) {
      const nfKey = nfKeyDaLinha(linha);
      const item = mapa.get(nfKey);
      let classeDesejada = '';
      if (item?.nota.status === 'concluida') classeDesejada = 'rln-concluida';
      else if (item?.nota.status === 'abortada') classeDesejada = 'rln-abortada';
      else if (['ignorada', 'adiada_tecnica'].includes(item?.nota.status)) classeDesejada = 'rln-ignorada';
      else if (item?.indice === estado.indiceAtual) classeDesejada = 'rln-atual';
      else if (item) classeDesejada = 'rln-mapeada';
      else if (verificadas.has(somenteNumeros(nfKey))) classeDesejada = 'rln-verificada';

      const classeAtual = classesControle.find((classe) => linha.classList.contains(classe)) || '';
      if (classeAtual === classeDesejada) continue;
      linha.classList.remove(...classesControle);
      if (classeDesejada) linha.classList.add(classeDesejada);
    }
  }

  function atualizarNotaAtual(transformador) {
    return alterarEstado((estado) => ({
      ...estado,
      fila: estado.fila.map((nota, indice) => (
        indice === estado.indiceAtual ? transformador(nota) : nota
      )),
    }));
  }

  function finalizarNotaAtual(status, motivo, opcoes = {}) {
    // Janela atrasada não pode finalizar nem contaminar a NF seguinte.
    if (paginaAtual() !== 'consulta' && (!ehJanelaDoFluxo() || !conferirIdentidadeDaNota())) return null;
    cancelarCadastroPre();
    const estadoAntes = lerEstado();
    const atual = notaAtual(estadoAntes);
    if (!atual) return null;

    // Proteção central contra chamadas de abortar vindas de caminhos indiretos.
    // Apenas um clique CONSCIENTE em "Abortar atual" pode forçar avanço com AutoAbortar desligado.
    if (!lerAjustes().autoAbortar && ['abortada', 'nao_confirmada', 'adiada_tecnica'].includes(status)
      && opcoes.forcarAvancoManual !== true) {
      if (status === 'abortada') registrarDivergenciaPorMotivo(motivo);
      pausarPorAutoAbortarDesligado(`Resultado automático ${status}: ${motivo}`);
      return { pausado: true, nota: atual };
    }

    // Recebimento comprovado e verificação definitiva são memórias diferentes.
    const recebimentoComprovado = status === 'concluida'
      || (status === 'ignorada' && atual.statusRecebimentoJaExistente === 'Receber');
    const grade = status === 'abortada' ? (opcoes.avaliacaoGrade ||
      (paginaAtual() === 'consulta' ? avaliacaoPopupAtual(atual) : lerAvaliacaoGrade())) : null;
    const finalizadaEm = new Date().toISOString();
    // Usar exatamente o resultado deste aborto, nunca uma divergência antiga.
    const registro = aplicarResultadoAoRelatorio(estadoAntes, atual, status, motivo, finalizadaEm, grade, opcoes);
    // A mesma evidência definitiva recém-gravada no relatório alimenta a
    // memória NF. Não usar registros antigos, recebimentos, cancelamentos ou
    // resultados técnicos; a memória de chaves JSON continua independente.
    const verificadaNoMapeamento = estadoAntes.modoExecucao !== 'consulta' &&
      status === 'abortada' && registro?.nfKey === somenteNumeros(atual.nfKey) &&
      registro.finalizadaEm === finalizadaEm && registro.verificacaoDefinitiva === true &&
      abortoComResultadoDefinitivo(registro, motivo, opcoes);
    if (verificadaNoMapeamento) {
      marcarNotaVerificada(atual.nfKey);
      console.info(`[RLN] NF ${atual.nfKey}: divergência definitiva gravada nas verificadas.`, registro.tipos);
    }
    if (recebimentoComprovado && opcoes.marcarVerificada !== false &&
        estadoAntes.modoFila === 'chaves_json' && estadoAntes.modoExecucao === 'lancar') {
      marcarChaveJsonVerificada(atual.chaveAcesso, 'lancar');
    }

    const fila = estadoAntes.fila.map((nota, indice) => (
      indice === estadoAntes.indiceAtual
        ? {
          ...nota,
          status,
          detalheStatus: normalizarTexto(motivo),
          finalizadaEm,
          verificadaNoMapeamento,
        }
        : nota
    ));
    const proximoIndice = estadoAntes.indiceAtual + 1;
    const terminou = proximoIndice >= fila.length;

    salvarEstado({
      ...estadoAntes,
      fila,
      indiceAtual: proximoIndice,
      nfKeyAtual: '',
      aberturaSolicitadaEm: 0,
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      ultimaTela: '',
      alertaSistema: '',
      alertaEm: '',
      pesquisaChaveIniciadaEm: 0,
      pesquisaChaveEnterEm: 0,
      pesquisaChaveResultadoEm: 0,
      pesquisaChaveAssinaturaInicial: '',
      pesquisaChaveSemCompradorDesde: 0,
      liberacaoRomaneioId: '',
      liberacaoRomaneioIniciadaEm: 0,
      recuperacaoPedidos: null,
      nfKeySelecaoPedidosVisitada: '',
      preCadastroEsperaDesde: 0,
      divergenciaPendente: null,
      crfExec: null,
      etapa: terminou ? 'fila_concluida' : 'proxima_nota',
      mensagem: terminou
        ? `Fila concluída. Última nota: ${status}.`
        : `${motivo} Seguindo para a próxima nota.`,
      executando: !terminou,
      pausado: false,
      etapaAntesPausa: '',
    });
    const tipoRegistro = status === 'concluida'
      ? 'sucesso'
      : (['ignorada', 'adiada_tecnica'].includes(status) ? 'aviso' : 'erro');
    registrar(`${atual.nota || atual.nfKey}: ${motivo}`, tipoRegistro);
    return { terminou, nota: atual };
  }

  function falharEtapa(etapa, mensagem) {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    // Sem AutoAbortar, a PRIMEIRA falha já pausa para permitir baixar o HTML;
    // não tenta clicar de novo, não fecha popup e não avança o índice.
    if (!lerAjustes().autoAbortar) {
      pausarPorAutoAbortarDesligado(`Falha em ${etapa}: ${mensagem}`);
      return;
    }

    const chave = `${nota.nfKey}:${etapa}`;
    const quantidade = Number(estado.tentativas[chave] || 0) + 1;
    const tentativas = { ...estado.tentativas, [chave]: quantidade };

    if (quantidade < 2) {
      salvarEstado({
        ...estado,
        tentativas,
        etapa: 'repetir_abertura',
        divergenciaPendente: null,
        aberturaSolicitadaEm: 0,
        acaoAtual: '',
        acaoSolicitadaEm: 0,
        ultimaTela: '',
        alertaSistema: '',
        mensagem: `Falha 1/2: ${mensagem} Vou tentar esta nota mais uma vez.`,
        executando: true,
        pausado: false,
      });
      atualizarNotaAtual((item) => ({
        ...item,
        status: 'tentando_novamente',
        detalheStatus: mensagem,
      }));
      registrar(`Falha 1/2 na nota ${nota.nota || nota.nfKey}: ${mensagem}`, 'aviso');
      return;
    }

    salvarEstado({ ...estado, tentativas });
    finalizarNotaAtual('abortada', `Falha repetida 2/2: ${mensagem}`, { falhaTecnica: true });
  }

  function fecharDocumentoDoFluxo() {
    if (paginaAtual() === 'consulta') return;
    documentoEncerradoParaRobo = true;
    window.setTimeout(() => {
      try {
        window.close();
      } catch {
        // Mesmo se o navegador impedir o fechamento, este documento fica inerte.
      }
    }, 80);
  }

  function falharEFechar(etapa, mensagem) {
    if (paginaAtual() === 'consulta' || (ehJanelaDoFluxo() && conferirIdentidadeDaNota())) {
      registrarDivergenciaPorMotivo(mensagem);
    }
    if (!lerAjustes().autoAbortar) {
      pausarPorAutoAbortarDesligado(`Falha em ${etapa}: ${mensagem}`);
      return; // Janela fica ABERTA, DOM intacto e índice inalterado.
    }
    // IMPORTANTE: primeiro tornamos esta janela inerte. Assim uma falha não
    // consegue rodar de novo nesta mesma tela e consumir a segunda tentativa.
    if (paginaAtual() !== 'consulta') documentoEncerradoParaRobo = true;
    falharEtapa(etapa, mensagem);
    if (paginaAtual() !== 'consulta') {
      window.setTimeout(() => {
        try {
          window.close();
        } catch {
          // A janela nomeada será reutilizada na repetição.
        }
      }, 80);
    }
  }

  function abortarAutomaticamente(motivo, opcoes = {}) {
    const estadoPesquisa = lerEstado();
    const notaPesquisa = notaAtual(estadoPesquisa);
    if (notaPesquisa && estadoPesquisa.tentativas[`${notaPesquisa.nfKey}:pesquisa_pedidos_incompleta`] &&
        (tiposDivergenciaPorMotivo(motivo).includes('sem_pedido') ||
         pendenciaDivergenciaDaNota(estadoPesquisa, notaPesquisa)?.tipos?.includes('sem_pedido'))) {
      pausarFalhaTecnicaPedidos('O pedido comprovado em pesquisa incompleta foi rejeitado pela Bluesoft; ausência de outros pedidos não comprovada. ' + motivo);
      return;
    }
    if (paginaAtual() === 'consulta' || (ehJanelaDoFluxo() && conferirIdentidadeDaNota())) {
      registrarDivergenciaPorMotivo(motivo);
    }
    if (!lerAjustes().autoAbortar) {
      if (paginaAtual() !== 'consulta' && !conferirIdentidadeDaNota()) return;
      pausarPorAutoAbortarDesligado(motivo);
      return;
    }
    const estado = lerEstado();
    const atual = notaAtual(estado);
    if (!atual) {
      fecharDocumentoDoFluxo();
      return;
    }

    if (paginaAtual() !== 'consulta') {
      const dona = obterNfKeyDonaDoDocumento();

      // Uma janela antiga jamais pode abortar a nota que acabou de virar a
      // notaAtual da fila. Se a propriedade não bater, apenas matamos a janela.
      if (dona && somenteNumeros(atual.nfKey) !== dona) {
        fecharDocumentoDoFluxo();
        return;
      }

      // Desliga o monitor ANTES de avançar indiceAtual. Mesmo que window.close()
      // demore ou seja bloqueado, esta tela nunca mais executará outra nota.
      documentoEncerradoParaRobo = true;
    }

    const resultado = finalizarNotaAtual('abortada', motivo, opcoes);
    if (resultado?.pausado) documentoEncerradoParaRobo = false;
    if (paginaAtual() !== 'consulta' && resultado && !resultado.pausado) {
      window.setTimeout(() => {
        try {
          window.close();
        } catch {
          // A consulta principal já recebeu o avanço da fila.
        }
      }, 80);
    }
  }

  // Use Ctrl + F e procure por: PULAR NOTA INDISPONIVEL
  // Quando a URL ainda é a de recebimento, mas a Bluesoft devolve a tela
  // completa de consulta da Nota Fiscal, o recebimento já não está disponível
  // para esta nota (ex.: outro usuário concluiu/cancelou enquanto ela estava
  // na fila, ou ela entrou por um filtro incorreto). Não é falha do robô:
  // apenas marca como ignorada e segue para a próxima.
  function pularNotaIndisponivelAutomaticamente(motivo) {
    if (!lerAjustes().autoAbortar) {
      pausarPorAutoAbortarDesligado(`Nota indisponível no recebimento: ${motivo}`);
      return;
    }
    const estado = lerEstado();
    const atual = notaAtual(estado);
    if (!atual) {
      fecharDocumentoDoFluxo();
      return;
    }

    if (paginaAtual() !== 'consulta') {
      const dona = obterNfKeyDonaDoDocumento();
      if (dona && somenteNumeros(atual.nfKey) !== dona) {
        fecharDocumentoDoFluxo();
        return;
      }
      documentoEncerradoParaRobo = true;
    }

    const resultado = finalizarNotaAtual('ignorada', motivo);
    if (paginaAtual() !== 'consulta' && resultado && !resultado.pausado) {
      window.setTimeout(() => {
        try {
          window.close();
        } catch {
          // A consulta principal continuará a fila normalmente.
        }
      }, 80);
    }
  }

  function pausarAutomacao(motivo, etapa = 'decisao_manual_necessaria') {
    cancelarCadastroPre();
    const estado = lerEstado();
    if (estado.pausado && estado.etapa === etapa && estado.mensagem === motivo) return;
    salvarEstado({
      ...estado,
      pausado: true,
      // Mantém a etapa real para Retomar voltar à MESMA nota/tela.
      etapaAntesPausa: estado.pausado
        ? (estado.etapaAntesPausa || estado.etapa)
        : estado.etapa,
      etapa,
      acaoAtual: etapa === 'pausa_tecnica_pedidos' ? estado.acaoAtual : '',
      acaoSolicitadaEm: etapa === 'pausa_tecnica_pedidos' ? estado.acaoSolicitadaEm : 0,
      mensagem: motivo,
    });
    registrar(motivo, 'aviso');
  }

  function pausarPorAutoAbortarDesligado(motivo) {
    const estado = lerEstado();
    if (estado.pausado) return true;
    if (paginaAtual() === 'consulta' && estado.etapa === ETAPA_PRE_CADASTRO) {
      pausarAutomacao(`AutoAbortar desligado: ${motivo} Nenhuma janela de lançamento foi aberta. Corrija a situação e escolha Retomar ou Abortar atual.`, 'pausa_autoabortar');
      atualizarNotaAtual(item => ({ ...item, status: 'pausada_para_analise', detalheStatus: normalizarTexto(motivo) }));
      return true;
    }
    pausarAutomacao(
      `AutoAbortar desligado: ${motivo} A nota e a janela foram preservadas. `
      + 'Use "Baixar HTML desta tela" na janela problemática; depois escolha Retomar ou Abortar atual manualmente.',
      'pausa_autoabortar',
    );
    atualizarNotaAtual((item) => ({
      ...item,
      status: 'pausada_para_analise',
      detalheStatus: normalizarTexto(motivo),
    }));
    return true;
  }

  // Só problemas de indisponibilidade, não notas comprovadamente Receber.
  function ignorarProblemaOuPausar(motivo, opcoes = {}) {
    if (!lerAjustes().autoAbortar) {
      pausarPorAutoAbortarDesligado(motivo);
      return { pausado: true };
    }
    return finalizarNotaAtual('ignorada', motivo, opcoes);
  }

  // =====================================================
  // FALHA DA AUTO APROVAÇÃO — AÇÃO CONFIGURÁVEL
  // =====================================================
  function tratarFalhaAutoAprovacao(motivo, codigo = '') {
    const mensagem = normalizarTexto(motivo) || 'A Auto aprovação da extensão falhou.';
    registrar(`Auto aprovação falhou; aplicando a política AutoAbortar: ${mensagem}`, 'aviso');
    abortarAutomaticamente(`Auto aprovação falhou: ${mensagem}`, { falhaTecnica: codigo !== 'auto_aprovacao_bloqueada_por_limite' });
  }

  function clicarIconeAbrindoJanelaUnica(icone) {
    const abrirOriginal = window.open;
    let capturada = null;

    try {
      window.open = function (url, _alvo, recursos) {
        capturada = abrirOriginal.call(window, url, NOME_JANELA_UNICA, recursos);
        return capturada;
      };

      icone.scrollIntoView({ block: 'center', behavior: 'auto' });
      icone.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      icone.click();
    } finally {
      window.open = abrirOriginal;
    }

    return capturada;
  }

  // =====================================================
  // PRÉ-LANÇAMENTO — PRODUTOS SEM CADASTRO (v0.5.19)
  // A etapa é comum às filas grade/JSON de lançamento. Não mexe na consulta pura.
  // Resultado positivo de falta de cadastro SEMPRE requer confirmação online.
  // =====================================================
  function codigoCadastroPreValido(valor) {
    const texto = String(valor ?? '').trim();
    return /^\d+$/.test(texto) && Number.isSafeInteger(Number(texto)) && Number(texto) > 0;
  }

  function validarDadosCadastroPre(dados, nfKey, agora = Date.now()) {
    if (!dados || dados.versao !== 1 || String(dados.notaFiscalKey) !== String(nfKey)
      || dados.analiseCompleta !== true || dados.origem !== 'json-confronto'
      || !Array.isArray(dados.itens) || !dados.itens.length
      || dados.totalItens !== dados.itens.length || !Number.isFinite(dados.coletadoEm)
      || agora < dados.coletadoEm || agora - dados.coletadoEm >= TTL_CADASTRO_NF_LIMPO_MS) return null;
    if (!dados.itens.every(i => i && (i.semCadastro === true
      ? i.produtoKey === null : i.semCadastro === false && codigoCadastroPreValido(i.produtoKey)))) return null;
    const semCadastro = dados.itens.filter(i => i.semCadastro === true);
    if (dados.totalItensSemCadastro !== semCadastro.length
      || dados.possuiItemSemCadastro !== (semCadastro.length > 0)) return null;
    return { total: dados.itens.length, semCadastro, codigos: dados.itens
      .filter(i => !i.semCadastro).map(i => String(Number(i.produtoKey))) };
  }

  function lerCadastroPreDoCompradores(nfKey, comprador) {
    // Prefere a estrutura atual da aba; se indisponível, usa a ponte v2.8.0.
    const nomes = nomesEmComprador(comprador).map(normalizarComparacao).sort().join('|');
    const coincide = lista => Array.isArray(lista) && lista.map(normalizarComparacao).sort().join('|') === nomes;
    try {
      const diag = window.__clnDiagnosticoItensNf?.(nfKey);
      if (diag?.estado === 'concluido' && diag.dadosItensVigentes === true && coincide(diag.compradores)) {
        const validado = validarDadosCadastroPre(diag.dadosItensNf, nfKey);
        if (validado) return validado;
      }
    } catch (_) { /* a ponte continua disponível */ }
    const candidatos = [];
    for (const [i, chave] of CHAVES_COMPRADORES_PRE_CADASTRO.entries()) {
      try {
        const mapa = JSON.parse((i === 0 ? localStorage : sessionStorage).getItem(chave) || 'null');
        const reg = mapa?.versao === 1 ? mapa.registros?.[nfKey] : null;
        if (!reg || !coincide(reg.compradores) || Number(reg.expiraEm || 0) <= Date.now()) continue;
        const validado = validarDadosCadastroPre(reg.dadosItensNf, nfKey);
        if (validado) candidatos.push({ validado, coletadoEm: reg.dadosItensNf.coletadoEm });
      } catch (_) { /* armazenamento indisponível não é prova */ }
    }
    candidatos.sort((a, b) => b.coletadoEm - a.coletadoEm);
    // Se duas fontes divergirem, consultar novamente em vez de confiar no cache.
    if (candidatos.some(c => c.validado.semCadastro.length)) return null;
    return candidatos[0]?.validado || null;
  }

  function interpretarConfrontoCadastroPre(dados, nfKey) {
    if (String(dados?.nfKey) !== String(nfKey) || !Array.isArray(dados?.itens) || !dados.itens.length) {
      throw new Error('Confronto sem itens faturados confirmados ou NF diferente.');
    }
    const semCadastro = [], codigos = [];
    for (const [indice, item] of dados.itens.entries()) {
      if (!item || typeof item !== 'object' || !item.nfe || typeof item.nfe !== 'object') {
        throw new Error(`Estrutura desconhecida no item faturado ${indice + 1}.`);
      }
      if (item.produtoKey === 0 || item.produtoKey === '0') {
        semCadastro.push({ indice: indice + 1, descricao: normalizarTexto(item.produto || item.produtoDescricao || '') });
      } else if (codigoCadastroPreValido(item.produtoKey)) {
        codigos.push(String(Number(item.produtoKey)));
      } else {
        throw new Error(`Código de produto não comprovado no item faturado ${indice + 1}.`);
      }
    }
    return { total: dados.itens.length, semCadastro, codigos };
  }

  async function consultarCadastroPre(nfKey, controller) {
    const timer = setTimeout(() => controller.abort(), TEMPO_MAXIMO_PRE_CADASTRO_MS);
    try {
      const url = `/flex//erp-app/areas/operacao/recebimento/confronto-nfe-x-pedido/${encodeURIComponent(nfKey)}.action`;
      const resposta = await fetch(url, { method: 'GET', credentials: 'same-origin', cache: 'no-store',
        signal: controller.signal, headers: { Accept: 'application/json, text/plain, */*' } });
      if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
      return interpretarConfrontoCadastroPre(await resposta.json(), nfKey);
    } finally { clearTimeout(timer); }
  }

  function mesmaExecucaoCadastroPre(trabalho, estado, nota) {
    return trabalho && estado.executando && !estado.pausado && estado.modoExecucao === 'lancar'
      && estado.controladorId === ABA_ID && estado.etapa === ETAPA_PRE_CADASTRO
      && trabalho.nfKey === String(nota?.nfKey) && trabalho.indice === estado.indiceAtual
      && trabalho.atualizadoEm === estado.atualizadoEm;
  }

  function cancelarCadastroPre() {
    if (preCadastroEmCurso) preCadastroEmCurso.controller.abort();
    preCadastroEmCurso = null;
  }

  function verificarCadastroAntesDeAbrir(estado, nota, linha) {
    const nfKey = String(nota.nfKey);
    const comprador = compradorDaLinha(linha);
    // Nunca usar um comprador antigo da fila como autorização isolada.
    if (!comprador.pronto) {
      cancelarCadastroPre();
      const inicio = estado.preCadastroEsperaDesde || Date.now();
      if (Date.now() - inicio >= TEMPO_MAXIMO_COMPRADOR_PRE_CADASTRO_MS) {
        abortarAutomaticamente('Pré-lançamento: não foi possível confirmar o comprador da NF.');
      } else if (estado.etapa !== ETAPA_PRE_CADASTRO || !estado.preCadastroEsperaDesde) {
        salvarEstado({ ...estado, etapa: ETAPA_PRE_CADASTRO, preCadastroEsperaDesde: inicio,
          mensagem: `NF ${nota.nota || nfKey}: aguardando confirmação do comprador antes de abrir.` });
      }
      return false;
    }
    if (!comprador.nome && linha.querySelector('.cln-comprador-nfe-celula .cln-comprador-nfe-erro')) {
      cancelarCadastroPre();
      if (estado.etapa !== ETAPA_PRE_CADASTRO) salvarEstado({ ...estado, etapa: ETAPA_PRE_CADASTRO });
      abortarAutomaticamente('Pré-lançamento: a extensão não conseguiu confirmar os compradores da NF.');
      return false;
    }
    if (!comprador.nome || !compradorEstaSelecionado(comprador.nome)) {
      cancelarCadastroPre();
      finalizarNotaAtual('ignorada', `NF ${nota.nota || nfKey}: sem comprador identificado ou selecionado. Nenhum lançamento aberto.`, { marcarVerificada: false });
      return false;
    }
    if (nota.comprador !== comprador.nome) {
      cancelarCadastroPre();
      atualizarNotaAtual(item => ({ ...item, comprador: comprador.nome }));
      return false;
    }
    let resultado = null;
    if (mesmaExecucaoCadastroPre(preCadastroEmCurso, estado, nota)) {
      if (!preCadastroEmCurso.terminou) return false;
      const trabalho = preCadastroEmCurso;
      preCadastroEmCurso = null;
      if (trabalho.erro) {
        registrar(`Detalhe da falha na consulta pré-lançamento da NF ${nfKey}: ${trabalho.erro}`, 'aviso');
        abortarAutomaticamente('Pré-lançamento: não foi possível confirmar o cadastro dos itens. Consulte o histórico.');
        return false;
      }
      resultado = trabalho.resultado;
    } else {
      cancelarCadastroPre();
      const cache = lerCadastroPreDoCompradores(nfKey, comprador.nome);
      // A célula deve comprovar que a estrutura nova estava presente na última pintura.
      const celula = linha.querySelector('.cln-comprador-nfe-celula');
      const divergenciaAnterior = lerRelatorioDivergencias()[nfKey]?.tipos?.includes('sem_produtos_cadastrados');
      if (!divergenciaAnterior && cache && !cache.semCadastro.length && cache.codigos.length
        && celula?.dataset.clnItensNfCompleto === '1'
        && celula.dataset.clnItensNfSemCadastro === '0'
        && Number(celula.dataset.clnItensNfTotal) === cache.total) return cache;
      const pronto = salvarEstado({ ...estado, etapa: ETAPA_PRE_CADASTRO,
        preCadastroEsperaDesde: 0, mensagem: `NF ${nota.nota || nfKey}: conferindo cadastro dos itens na Bluesoft antes de abrir.` });
      const trabalho = { nfKey, indice: pronto.indiceAtual, atualizadoEm: pronto.atualizadoEm,
        controller: new AbortController(), terminou: false, resultado: null, erro: '' };
      preCadastroEmCurso = trabalho;
      consultarCadastroPre(nfKey, trabalho.controller).then(resultado => {
        trabalho.resultado = resultado;
      }).catch(erro => {
        trabalho.erro = normalizarTexto(erro?.name === 'AbortError' ? 'tempo limite ou consulta cancelada' : erro?.message || erro) || 'falha de consulta';
      }).finally(() => { trabalho.terminou = true; });
      return false;
    }
    // Se a nota atual não tem NENHUM produto cadastrado, a regra de comprador
    // não pode ser comprovada pelo nome antigo. Não gerar divergência de despesas.
    if (!resultado.codigos.length) {
      finalizarNotaAtual('ignorada', `NF ${nota.nota || nfKey}: nenhum produto cadastrado para confirmar comprador. Nenhum lançamento aberto.`, { marcarVerificada: false });
      return false;
    }
    if (resultado.semCadastro.length) {
      const exemplos = resultado.semCadastro.slice(0, 3).map(i => i.descricao || `item ${i.indice}`).join('; ');
      const motivo = `Sem produtos cadastrados: ${resultado.semCadastro.length}/${resultado.total} item(ns) faturado(s) na NF ${nota.nota || nfKey}. ${exemplos}${resultado.semCadastro.length > 3 ? '; outros itens' : ''}. Confirmado na Bluesoft antes de abrir o lançamento.`;
      // Registro explícito: o tipo também entra no relatório WhatsApp e na edição manual.
      registrarDivergenciaNota('sem_produtos_cadastrados', nota);
      abortarAutomaticamente(motivo);
      return false;
    }
    return resultado;
  }

  function abrirNotaAtual() {
    if (paginaAtual() !== 'consulta') return;
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    if (janelaNota && !janelaNota.closed) {
      if (ficouEstavel('janela_anterior_aberta', `${estado.indiceAtual}|${nota.nfKey}`, TEMPO_MAXIMO_CORRECAO_PEDIDOS)) {
        pausarFalhaTecnicaPedidos('A janela anterior continua aberta. Confira e feche a janela antes de abrir outra NF.');
        return;
      }
      try {
        janelaNota.focus();
      } catch {
        // A janela continua sendo acompanhada pelo armazenamento compartilhado.
      }
      return;
    }

    const linha = linhaPeloNfKey(nota.nfKey);

    // CANCELADA ANTES DE LANÇAR — FILA MAPEADA
    // Esta verificação acontece ANTES de procurar/clicar o ícone da nota.
    if (linha && estadoDaLinhaConsultaJson(linha).canceladaSefaz) {
      finalizarNotaAtual(
        'abortada',
        `NF ${nota.nota || nota.nfKey} está cancelada na consulta da Bluesoft. Abortada antes de tentar lançar.`,
        { cancelamentoConfirmado: true },
      );
      return;
    }

    // Segunda protecao, no instante da abertura. Tambem cobre a fila mapeada
    // e o caso de outro operador ter mudado o status enquanto a NF aguardava.
    if (linha && pularNotaSeJaReceberNaConsulta(linha)) return;

    const icone = linha ? iconeNotaDaLinha(linha) : null;
    if (!linha || !icone) {
      // A NF desapareceu da consulta antes de abrir: não vamos repetir/aguardar.
      // Ausência NÃO é prova de que tenha sido recebida. Registra ignorada.
      ignorarProblemaOuPausar(
        `NF ${nota.nota || nota.nfKey} indisponível antes de abrir (linha ou ícone ausente na grade). Sem recebimento confirmado.`);
      return;
    }

    // Só depois das proteções existentes de status/identidade/disponibilidade.
    const cadastroConfirmado = estado.modoExecucao === 'lancar' ? verificarCadastroAntesDeAbrir(estado, nota, linha) : null;
    if (estado.modoExecucao === 'lancar' && !cadastroConfirmado) return;
    const totalFaturados = Number.isSafeInteger(cadastroConfirmado?.total) && cadastroConfirmado.total > 0 ? cadastroConfirmado.total : null;

    // Abrir NÃO é confirmação: memória somente na conclusão comprovada.

    const solicitadaEm = Date.now();
    salvarEstado({
      ...estado,
      etapa: 'abrindo_tela_recebimento',
      crfExec: {...(crfExecAtual(estado, nota) ? {...crfExecAtual(estado,nota),totalizacaoOk:false,pedidoVarredura:null,autorizacao:null,selecao:null} : crfNovo(estado,nota)), totalFaturados},
      preCadastroEsperaDesde: 0,
      mensagem: `Abrindo ${nota.nota || `nfKey ${nota.nfKey}`} — comprador: ${nota.comprador}.`,
      nfKeyAtual: nota.nfKey,
      aberturaSolicitadaEm: solicitadaEm,
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      ultimaTela: '',
      alertaSistema: '',
    });
    atualizarNotaAtual((item) => ({
      ...item,
      status: 'abrindo',
      detalheStatus: 'Aguardando a Bluesoft responder.',
    }));
    registrar(`Abrindo a nota ${nota.nota || nota.nfKey} para ${nota.comprador}.`, 'info');

    try {
      janelaNota = clicarIconeAbrindoJanelaUnica(icone);
      // Registra o nfKey logo na abertura: sobrevive à navegação para
      // prosseguirDosItensDePatrimonio.action?conversationId=..., sem depender
      // do nome da rota ou de um campo oculto que pode desaparecer.
      registrarIdentidadeNaJanela(janelaNota, nota.nfKey, solicitadaEm);
    } catch (erro) {
      falharEtapa('abrir_recebimento', `O clique no ícone falhou: ${erro.message || erro}`);
    }
  }

  function etapaSeguraParaRetomar(estado) {
    if (estado.liberacaoRomaneioId) return 'aguardando_fechamento_romaneio';
    const anterior = estado.etapaAntesPausa || '';
    if (etapaTecnicaAdiavel(estado.etapa) || estado.etapa === 'pausa_seguranca_adiamento') {
      if (anterior === 'proxima_nota' || anterior === 'repetir_abertura' || anterior === 'fila_mapeada') return anterior;
      return anterior || 'retomado_usuario';
    }
    if (estado.etapa === 'pausa_autoabortar' || estado.etapa === 'pausado_usuario'
      || estado.etapa === 'pausa_removida_versao_antiga') {
      if (paginaAtual() === 'consulta' && estado.modoFila === 'chaves_json'
        && ['pesquisando_chave', 'aguardando_comprador_chave'].includes(anterior)) {
        return 'pesquisando_chave'; // Reconsulta a MESMA chave sem abrir diretamente uma NF cujo comprador falhou.
      }
      if (paginaAtual() === 'consulta' && anterior === 'abrindo_tela_recebimento'
        && (!janelaNota || janelaNota.closed)) return 'repetir_abertura';
      if (anterior && anterior !== 'pausa_autoabortar' && anterior !== 'pausado_usuario') return anterior;
      return 'proxima_nota';
    }
    return ['proxima_nota', 'pausa_seguranca'].includes(estado.etapa)
      ? 'proxima_nota'
      : 'retomado_usuario';
  }

  function iniciarFila() {
    if (paginaAtual() !== 'consulta') {
      alertaDoRobo('Inicie a fila pela tela principal da consulta de NF-e.');
      return;
    }

    let estado = lerEstado();
    if (!estado.fila.length) {
      mapearFila();
      estado = lerEstado();
    }
    if (!estado.fila.length) return;
    if (estado.indiceAtual >= estado.fila.length) {
      alertaDoRobo('Esta fila já terminou. Clique em “Mapear” para criar uma nova.');
      return;
    }
    if (estado.executando && estado.pausado) {
      alternarPausa(); // "Iniciar fila" não reinicia nota que está em inspeção.
      return;
    }

    const somenteConsulta =
      estado.modoFila === 'chaves_json' &&
      estado.modoExecucao === 'consulta';
    const selecao = lerSelecaoCompradores();
    if (!somenteConsulta && !catalogoAtivoCrf()) { alertaDoRobo('Atualize o catálogo no módulo Compradores (S) antes de iniciar.'); return; }
    if (!somenteConsulta && !nomesDisponiveisCompradores().some(compradorEstaSelecionado)) {
      alertaDoRobo('Nenhum comprador selecionado para lançamento. Marque pelo menos um comprador antes de iniciar.');
      return;
    }

    salvarEstado({
      ...estado,
      executando: true,
      pausado: false,
      controladorId: ABA_ID,
      etapa: ['fila_mapeada', 'pausado_usuario', 'pausa_seguranca', 'retomado_usuario'].includes(estado.etapa)
        ? 'proxima_nota'
        : estado.etapa,
      mensagem:
        somenteConsulta
          ? 'Modo consulta iniciado. Pesquisando uma chave por vez sem abrir recebimento.'
          : 'Fila iniciada. Abrindo uma nota por vez.',
    });

    registrar(
      somenteConsulta
        ? 'Fila JSON iniciada em modo SOMENTE CONSULTA.'
        : 'Fila iniciada pelo usuário.',
      'sucesso'
    );

    if (somenteConsulta) {
      agendarPulsoConsultaJson(30);
    } else {
      monitorar();
    }
  }

  function alternarPausa() {
    if (timerConsultaRapidaJson) {
      window.clearTimeout(timerConsultaRapidaJson);
      timerConsultaRapidaJson = null;
    }

    const estado = lerEstado();
    if (!estado.fila.length || estado.indiceAtual >= estado.fila.length) return;
    if (estado.pausado && etapaTecnicaAdiavel(estado.etapa) && podeAdiarFalhaTecnicaPedidos()) {
      if (paginaAtual() === 'consulta' && estado.controladorId !== ABA_ID) salvarEstado({ ...estado, controladorId: ABA_ID });
      // Na janela da nota o controlador observará a mesma pausa e a opção ativa.
      // Não reinicia o watchdog nem repete a ação de recuperação.
      if (paginaAtual() !== 'consulta') {
        registrar('Adiamento solicitado; a consulta principal precisa estar aberta para confirmar o fechamento e avançar.', 'info');
      }
      monitorar();
      return;
    }
    const vaiPausar = !estado.pausado;
    const execRetomar = crfExecAtual(estado);
    const retomarLeitura = !vaiPausar && estado.etapa === 'varredura_tecnica_encerrada' && execRetomar?.pedidoVarredura
      ? { ...execRetomar, retomarLeituraId: execRetomar.pedidoVarredura.id } : estado.crfExec;
    cancelarCadastroPre();
    salvarEstado({
      ...estado,
      executando: true,
      pausado: vaiPausar,
      crfExec: retomarLeitura,
      etapa: vaiPausar ? 'pausado_usuario' : etapaSeguraParaRetomar(estado),
      recuperacaoPedidos: !vaiPausar && estado.recuperacaoPedidos
        ? { ...estado.recuperacaoPedidos, aguardandoDesde: Date.now() } : estado.recuperacaoPedidos,
      etapaAntesPausa: vaiPausar ? estado.etapa : '',
      preCadastroEsperaDesde: 0,
      acaoSolicitadaEm: !vaiPausar && estado.acaoAtual ? Date.now() : estado.acaoSolicitadaEm,
      // Uma espera antiga expiraria imediatamente após inspeção manual; só
      // zeramos o relógio quando a própria pesquisa será reiniciada.
      pesquisaChaveIniciadaEm: !vaiPausar && paginaAtual() === 'consulta'
        && etapaSeguraParaRetomar(estado) === 'pesquisando_chave'
        && ['pesquisando_chave', 'aguardando_comprador_chave'].includes(estado.etapaAntesPausa)
        ? 0 : estado.pesquisaChaveIniciadaEm,
      pesquisaChaveEnterEm: !vaiPausar && paginaAtual() === 'consulta'
        && etapaSeguraParaRetomar(estado) === 'pesquisando_chave'
        && ['pesquisando_chave', 'aguardando_comprador_chave'].includes(estado.etapaAntesPausa)
        ? 0 : estado.pesquisaChaveEnterEm,
      aberturaSolicitadaEm: !vaiPausar && etapaSeguraParaRetomar(estado) === 'repetir_abertura'
        ? 0 : !vaiPausar && etapaSeguraParaRetomar(estado) === 'abrindo_tela_recebimento'
          ? Date.now() : estado.aberturaSolicitadaEm,
      controladorId: paginaAtual() === 'consulta' && !vaiPausar ? ABA_ID : estado.controladorId,
      alertaSistema: vaiPausar ? estado.alertaSistema : '',
      alertaEm: vaiPausar ? estado.alertaEm : '',
      mensagem: vaiPausar ? 'Fila pausada pelo usuário.' : 'Fila retomada pelo usuário.',
    });
    registrar(vaiPausar ? 'Fila pausada.' : 'Fila retomada.', 'info');
    monitorar();
  }

  function abortarAtualManualmente() {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;
    const confirmou = window.confirm(
      `Abortar somente esta nota e seguir para a próxima?\n\n${nota.nota || nota.nfKey} — ${nota.comprador}`,
    );
    if (!confirmou) return;
    const avaliacaoGrade = paginaAtual() === 'consulta' ? avaliacaoPopupAtual(nota) : lerAvaliacaoGrade();
    if (paginaAtual() === 'consulta' && janelaNota && !janelaNota.closed) {
      try { janelaNota.close(); } catch {}
      if (!janelaNota.closed) { alertaDoRobo('Feche a janela da NF atual antes de abortar. A fila não avançou.'); return; }
      janelaNota = null;
    }
    const resultado = finalizarNotaAtual('abortada', 'Abortada manualmente pelo usuário.', { forcarAvancoManual: true, avaliacaoGrade });
    if (paginaAtual() !== 'consulta' && resultado && !resultado.terminou) {
      window.setTimeout(() => window.close(), 250);
    }
  }

  function concluirAtualManualmente() {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;
    const confirmou = window.confirm(
      `Você realmente terminou esta nota manualmente na Bluesoft?\n\n${nota.nota || nota.nfKey} — ${nota.comprador}\n\nO robô marcará esta nota como concluída e seguirá a fila.`,
    );
    if (!confirmou) return;
    const resultado = finalizarNotaAtual('concluida', 'Concluída manualmente pelo usuário.');
    if (paginaAtual() !== 'consulta' && resultado && !resultado.terminou) {
      window.setTimeout(() => window.close(), 250);
    }
  }

  function reiniciarControle() {
    if (timerConsultaRapidaJson) {
      window.clearTimeout(timerConsultaRapidaJson);
      timerConsultaRapidaJson = null;
    }

    const confirmou = window.confirm(
      'Limpar apenas o controle local desta fila? Isso não desfaz nada que já tenha sido feito na Bluesoft.',
    );
    if (!confirmou) return;
    cancelarCadastroPre();
    salvarEstado({ ...ESTADO_INICIAL });
    registrar('Controle local da fila reiniciado.', 'aviso');
  }

  function erroFatalDaPagina() {
    const titulo = normalizarComparacao(document.title);
    const texto = normalizarComparacao(document.body?.innerText || '').slice(0, 12000);
    const conjunto = `${titulo} ${texto}`;
    const sinais = [
      'http status 500',
      'http status 502',
      'http status 503',
      'internal server error',
      'bad gateway',
      'gateway timeout',
      'service unavailable',
      'erro interno do servidor',
      'the request could not be satisfied',
      'nao foi possivel completar a operacao',
      'nonuniqueobjectexception',
    ];
    return sinais.find((sinal) => conjunto.includes(sinal)) || '';
  }

  function carregamentoVisivel() {
    const seletores = [
      '.waiting',
      '.blockUI.blockOverlay',
      '.blockUI.blockMsg',
      '.loading:not(.ng-hide)',
      '.loading-overlay',
      '.spinner:not(.ng-hide)',
      '[data-loading="true"]',
    ];
    return seletores.some((seletor) => (
      Array.from(document.querySelectorAll(seletor)).some(elementoVisivel)
    ));
  }

  function mensagemErroVisivel() {
    const seletores = [
      '.errorBox li',
      '.alert-danger',
      '.alert-error',
      '.validation-summary-errors li',
      '.ui-state-error',
    ];
    const mensagens = seletores.flatMap((seletor) => (
      Array.from(document.querySelectorAll(seletor))
        .filter(elementoVisivel)
        .map((elemento) => normalizarTexto(elemento.textContent))
        .filter(Boolean)
    ));
    return [...new Set(mensagens)].join(' | ');
  }

  function assinaturaElementos(elementos) {
    return elementos.filter(Boolean).map((elemento) => {
      if (elemento instanceof HTMLInputElement) {
        return `${elemento.id}|${elemento.name}|${elemento.type}|${elemento.value}|${elemento.checked}|${elemento.disabled}`;
      }
      if (elemento instanceof HTMLSelectElement) {
        return `${elemento.id}|${elemento.name}|${elemento.value}|${elemento.selectedIndex}|${elemento.disabled}`;
      }
      if (elemento instanceof HTMLTextAreaElement) {
        return `${elemento.id}|${elemento.name}|${elemento.value}|${elemento.disabled}`;
      }
      return `${elemento.id}|${normalizarTexto(elemento.textContent)}|${elemento.disabled || false}`;
    }).join('¦');
  }

  function ficouEstavel(chave, assinatura, tempoMinimo) {
    const agora = Date.now();
    const registro = estabilidadePorChave.get(chave);

    if (!registro || registro.assinatura !== assinatura) {
      estabilidadePorChave.set(chave, {
        assinatura,
        desde: agora,
        ultimoUso: agora,
      });

      // Proteção simples para não deixar o Map crescer indefinidamente
      // por causa de chaves dinâmicas de notas já encerradas.
      if (estabilidadePorChave.size > 250) {
        const antigos = [...estabilidadePorChave.entries()]
          .sort((a, b) => (a[1].ultimoUso || 0) - (b[1].ultimoUso || 0))
          .slice(0, estabilidadePorChave.size - 200);
        antigos.forEach(([chaveAntiga]) => estabilidadePorChave.delete(chaveAntiga));
      }

      return false;
    }

    registro.ultimoUso = agora;
    return agora - registro.desde >= tempoMinimo;
  }

  function botaoPronto(botao) {
    return Boolean(
      botao
      && elementoVisivel(botao)
      && !botao.disabled
      && botao.getAttribute('aria-disabled') !== 'true'
      && !botao.classList.contains('disabled')
      && !carregamentoVisivel()
    );
  }

  function clicarElemento(elemento) {
    if (!elemento) throw new Error('Elemento não encontrado para o clique.');
    elemento.scrollIntoView({ block: 'center', behavior: 'auto' });
    elemento.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    elemento.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    elemento.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    elemento.click();
  }

  function solicitarAcao(chaveAcao, etapaFalha, mensagem, elemento) {
    const estado = lerEstado();
    const acaoPedidos = etapaFalha.startsWith('correcao_pedidos_') || etapaFalha === 'selecao_pedidos';
    if (estado.acaoAtual === chaveAcao) {
      if (Date.now() - Number(estado.acaoSolicitadaEm || 0) >= (acaoPedidos ? TEMPO_MAXIMO_CORRECAO_PEDIDOS : TEMPO_MAXIMO_TRANSICAO)) {
        if (acaoPedidos) { pausarFalhaTecnicaPedidos(`A Bluesoft não confirmou: ${mensagem}`); return false; }
        falharEFechar(etapaFalha, `A Bluesoft não mudou de tela após: ${mensagem}`);
      }
      return false;
    }
    if (!botaoPronto(elemento)) return false;

    salvarEstado({
      ...estado,
      etapa: `executando_${etapaFalha}`,
      mensagem,
      acaoAtual: chaveAcao,
      acaoSolicitadaEm: Date.now(),
      acaoDocumentoId: ABA_ID,
      aberturaSolicitadaEm: 0,
    });
    registrar(mensagem, 'info');
    try {
      clicarElemento(elemento);
      return true;
    } catch (erro) {
      if (acaoPedidos) { pausarFalhaTecnicaPedidos(`Resultado do clique desconhecido: ${erro.message || erro}`); return false; }
      falharEFechar(etapaFalha, `O clique falhou: ${erro.message || erro}`);
      return false;
    }
  }

  function detectarTelaDoFluxo() {
    const pagina = paginaAtual();
    if (pagina === 'status_recebimento') return 'status_recebimento';
    if (pagina === 'divergencia_financeira') return 'divergencia_financeira';

    // A Bluesoft pode exibir o romaneio final sem trocar a URL genérica do
    // recebimento. Por isso, a identificação principal é feita pelo conteúdo.
    const formRomaneio = document.querySelector('#formRomaneio[action*="salvarRomaneio"]');
    const salvarRomaneio = document.querySelector('#btnSalvarRomaneioMantendoNaMesmaTela');
    if (formRomaneio && salvarRomaneio) return 'final_romaneio';

    // A rota "prosseguirDosItensDePatrimonio" também funciona como passagem
    // para telas opcionais. Ela só é final quando o conteúdo acima comprova.
    if (document.querySelector('#formDivergencia[action*="salvarDivergencia"]')
      && document.querySelector('#statusDivergenciaNotaFiscalKey')
      && document.querySelector('#btn-prosseguir')) return 'divergencia_itens';

    // Use Ctrl + F e procure por: DETECCAO POR CONTEUDO EM QUALQUER ROTA
    //
    // Não bloqueamos mais a análise por URL. Se estamos na janela única da nota,
    // as etapas abaixo são reconhecidas pelos formulários/botões presentes no DOM.
    // Isso permite que a Bluesoft troque o endereço durante o lançamento sem
    // interromper o robô.
    if (pagina === 'consulta') return '';

    // Use Ctrl + F e procure por: NOTA INDISPONIVEL PARA RECEBIMENTO
    // A Bluesoft pode manter a URL prosseguirComRecebimento.action, porém
    // devolver a página completa de consulta da Nota Fiscal quando a nota
    // já não pode mais ser recebida por esta janela. A assinatura abaixo é
    // propositalmente específica: formulário de consulta + abas da NF e
    // ausência dos formulários conhecidos do fluxo ativo.
    const formConsultaNotaFiscal = document.querySelector('#formConsultaNotaFiscal');
    const abasConsultaNotaFiscal = document.querySelector('#tab');
    const possuiFormularioAtivoRecebimento = Boolean(
      document.querySelector(
        '#formSelecionarCfop, #formRodape, #formConhecimentoTransporte, '
        + '#formPedidos, #formExibePedidos, #formEditarItem, #formTotalizacao, '
        + '#formRomaneio, #formDivergencia, #formItensBloqueados, '
        + '#formExibePedidosDivergentes, #formExibeItensNaoPedidos'
      )
    );
    if (formConsultaNotaFiscal && abasConsultaNotaFiscal && !possuiFormularioAtivoRecebimento) {
      return 'nota_indisponivel_recebimento';
    }

    // Depois de Vincular pedido(s), os itens podem não pertencer aos pedidos.
    // Na primeira ocorrência com pedido(s) identificável(is), tentamos voltar,
    // desvincular os pedidos e entregar novamente à extensão de seleção.
    // A segunda ocorrência não repete a correção.
    if (document.querySelector('#formExibeItensNaoPedidos')
      && document.querySelector('#tabelaItensNaoPedidos tbody tr')
      && document.querySelector('#btn-prosseguir-itens-nao-encontrados')) return 'itens_nao_encontrados';

    // Há duas variações de divergência de regra fiscal na Bluesoft.
    //
    // 1) "Prosseguir com regras diferentes": tenta uma única vez. A Bluesoft
    //    reprocessa e volta para o começo do recebimento. Se esta mesma tela
    //    reaparecer depois, ou se o próprio clique devolver a mensagem de
    //    divergência ainda existente, a nota atual deve ser abortada.
    if (document.querySelector('#formExibePedidosDivergentes')
      && document.querySelector('#divergenciasRegrasFiscais')
      && document.querySelector('#btnProsseguirComRegraDiferente')) {
      return 'divergencia_regras_fiscais_regra_diferente';
    }

    // 2) Variação já conhecida com "Reprocessar Todos os Pedidos".
    if (document.querySelector('#formExibePedidosDivergentes')
      && document.querySelector('#btnReprocessarPedidos')
      && document.querySelector('.legenda-cores-divergencia-regra-fiscal')) return 'divergencia_regras_fiscais';

    // Itens bloqueados porque a diferença entre custo e preço de venda ficou
    // acima do percentual permitido. A política é escolhida ANTES da fila:
    // abortar automaticamente ou pausar para decisão. Fornecedores gravados
    // como "sempre liberar" continuam avançando automaticamente.
    if (document.querySelector('#formItensBloqueados')
      && document.querySelector('#tabelaItensBloquedos tbody tr')
      && document.querySelector('button[onclick*="prosseguirParaTotalizacao"]')) {
      return 'itens_bloqueados_custo_preco';
    }

    if (document.querySelector('#formTotalizacao') && document.querySelector('#tabelaTotalizacao')) return 'totalizacao';
    if (document.querySelector('#formEditarItem') && document.querySelector('#btnProsseguirDoItemPedido')) return 'itens_impostos';
    if (document.querySelector('#formExibePedidos') && document.querySelector('#btnProsseguirParaEditarItens')) return 'pedidos_vinculados';

    // Use Ctrl + F e procure por: PEDIDOS VINCULADOS VAZIOS
    // Há um estado da Bluesoft em que a página mostra apenas o título
    // "Pedidos vinculados", sem grade, sem pedidoKeys, sem botão Vincular e
    // sem Prosseguir. Neste caso não existe pedido apresentado ao robô para
    // tentar vínculo nesta tela. A busca nativa ainda precisa ser executada.
    const formExibePedidos = document.querySelector('#formExibePedidos');
    const possuiPedidoVinculado = Boolean(document.querySelector('#dadosPedidos tbody tr'));
    const possuiTelaSelecaoPedidos = Boolean(document.querySelector('#formPedidos input[name="pedidoKeys"], #formPedidos #btnVincular'));
    const botaoVincularOutrosPedidos = Array.from(document.querySelectorAll('button'))
      .find((botao) => String(botao.getAttribute('onclick') || '').includes('vincularOutrosPedidos'));
    if (formExibePedidos
      && !possuiPedidoVinculado
      && !document.querySelector('#btnProsseguirParaEditarItens')
      && !possuiTelaSelecaoPedidos
      && botaoVincularOutrosPedidos) return 'pedidos_sem_pedido';

    if (document.querySelector('#formPedidos') && document.querySelector('#btnVincular')) return 'selecao_pedidos';
    if (document.querySelector('#formConhecimentoTransporte')) return 'frete';

    // Use Ctrl + F e procure por: RODAPE CALCULO IMPOSTO
    // Algumas NFs chegam a uma tela intermediária que possui somente o
    // #formRodape ("Cálculo do imposto") e o #btnProsseguir. Ela não contém
    // #formSelecionarCfop, portanto não é a tela inicial de dados básicos.
    // É uma etapa normal do fluxo e deve ser avançada automaticamente.
    if (document.querySelector('#formRodape[action*="preencheRodape"]')
      && document.querySelector('#btnProsseguir[onclick*="prosseguirDoPreencheRodape"]')
      && !document.querySelector('#formSelecionarCfop')) {
      return 'rodape_calculo_imposto';
    }

    if (document.querySelector('#formSelecionarCfop') && document.querySelector('#formRodape')) return 'dados_basicos';
    return 'recebimento_desconhecido';
  }

  function reconhecerTelaNoEstado(tela, mensagem) {
    const estado = lerEstado();
    if (estado.ultimaTela === tela) return estado;
    const atualizado = salvarEstado({
      ...estado,
      ultimaTela: tela,
      divergenciaPendente: tela === 'recebimento_desconhecido' || estado.divergenciaPendente?.tela === tela
        ? estado.divergenciaPendente : null,
      etapa: `tela_${tela}`,
      mensagem,
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      aberturaSolicitadaEm: 0,
    });
    registrar(`Tela reconhecida: ${tela.replaceAll('_', ' ')}.`, 'sucesso');
    return atualizado;
  }

  function nfKeyDaPagina() {
    // Algumas telas finais usam conversationId na URL e não carregam nfKey ali.
    const parametros = new URLSearchParams(location.search);
    const pelaUrl = somenteNumeros(parametros.get('nfKey') || parametros.get('notaFiscalKey'));
    if (pelaUrl) return pelaUrl;

    const campos = Array.from(document.querySelectorAll(
      'input[name="nfKey"], input#nfKey, input[name="notaFiscalKey"], input#notaFiscalKey'
    ));
    const chaves = [...new Set(campos.map(campo => somenteNumeros(campo.value)).filter(Boolean))];
    const estado = lerEstado();
    const esperado = somenteNumeros(estado.nfKeyAtual || notaAtual(estado)?.nfKey);
    if (esperado && chaves.includes(esperado)) return esperado;
    return chaves.length === 1 ? chaves[0] : '';
  }

  // IDENTIDADE PERSISTENTE DA JANELA: sessionStorage é exclusivo do popup.
  // Não depende da URL atual, pois a Bluesoft troca nfKey por conversationId.
  function lerNfKeyRegistradaNaJanela() {
    if (!ehJanelaDoFluxo()) return '';
    try {
      const registro = JSON.parse(sessionStorage.getItem(CHAVE_IDENTIDADE_JANELA) || 'null');
      const chave = somenteNumeros(registro?.nfKey);
      const momento = Number(registro?.aberturaEm || 0);
      if (chave && momento && Date.now() - momento >= 0
        && Date.now() - momento < 12 * 60 * 60 * 1000) return chave;
    } catch {}
    return '';
  }

  function registrarIdentidadeNaJanela(alvo, nfKey, aberturaEm = Date.now()) {
    const chave = somenteNumeros(nfKey);
    if (!alvo || !chave) return false;
    try {
      if (alvo.name !== NOME_JANELA_UNICA) return false;
      alvo.sessionStorage.setItem(CHAVE_IDENTIDADE_JANELA, JSON.stringify({
        nfKey: chave,
        aberturaEm,
      }));
      return true;
    } catch {
      return false; // A URL/DOM continuam como fontes alternativas.
    }
  }

  function memorizarIdentidadeConfirmadaDestaPagina() {
    if (!ehJanelaDoFluxo()) return;
    const estado = lerEstado();
    const esperado = somenteNumeros(estado.nfKeyAtual || notaAtual(estado)?.nfKey);
    const comprovadoNaPagina = nfKeyDaPagina();
    // Nunca gravar na identidade do popup uma NF diferente da fila ativa.
    if (esperado && comprovadoNaPagina === esperado) {
      registrarIdentidadeNaJanela(window, esperado);
    }
  }

  // Use Ctrl + F e procure por: TRAVA DE PROPRIEDADE DA JANELA
  function obterNfKeyDonaDoDocumento() {
    if (paginaAtual() === 'consulta') return '';
    if (nfKeyDonaDoDocumento) return nfKeyDonaDoDocumento;

    const pelaPagina = nfKeyDaPagina();
    nfKeyDonaDoDocumento = pelaPagina || lerNfKeyRegistradaNaJanela();
    return nfKeyDonaDoDocumento;
  }

  function conferirIdentidadeDaNota() {
    if (paginaAtual() === 'consulta') return true;

    const estado = lerEstado();
    const esperado = somenteNumeros(estado.nfKeyAtual || notaAtual(estado)?.nfKey);
    const dona = obterNfKeyDonaDoDocumento();

    const atualNaPagina = nfKeyDaPagina();
    const nfFila = somenteNumeros(notaAtual(estado)?.nfKey);
    if (!esperado || !dona || !nfFila) return false;
    if (esperado === dona && esperado === nfFila && (!atualNaPagina || atualNaPagina === esperado)) return true;
    // Documento ainda pertence à nota da fila, mas o DOM mudou: pause, sem avançar.
    if (dona === esperado) {
      pausarFalhaTecnicaPedidos(`Contexto inconsistente: fila ${nfFila}, janela ${dona}, tela ${atualNaPagina || '?'}.`);
      return false;
    }

    // Esta é uma janela velha de uma nota anterior. Não registramos falha na
    // nota nova e, principalmente, não chamamos finalizarNotaAtual().
    documentoEncerradoParaRobo = true;
    console.warn(
      `[Robô Bluesoft] Janela antiga ignorada. nfKey da janela: ${dona}; nfKey atual da fila: ${esperado}.`,
    );
    window.setTimeout(() => {
      try {
        window.close();
      } catch {
        // A trava acima já impede qualquer nova ação desta janela.
      }
    }, 80);
    return false;
  }

  function valorMonetarioBr(texto) {
    const limpo = normalizarTexto(texto)
      .replace(/R\$/gi, '')
      .replace(/\s/g, '')
      .replace(/\./g, '')
      .replace(',', '.')
      .replace(/[^0-9+\-.]/g, '');
    if (!limpo || !/[0-9]/.test(limpo)) return Number.NaN;
    return Number(limpo);
  }

  function textoDeProblemaDeVinculo() {
    const padroes = [
      'item nao vinculado',
      'itens nao vinculados',
      'produto nao vinculado',
      'produtos nao vinculados',
      'item sem pedido',
      'itens sem pedido',
      'produto sem pedido',
      'produtos sem pedido',
      'item nao encontrado no pedido',
      'itens nao encontrados no pedido',
      'produto nao encontrado no pedido',
      'produtos nao encontrados no pedido',
    ];
    const elementos = Array.from(document.querySelectorAll(
      'h1, h2, h3, h4, h5, h6, .alert, .errorBox li, .warning, .ui-state-error, legend, p, td',
    )).filter(elementoVisivel);
    for (const elemento of elementos) {
      const texto = normalizarTexto(elemento.textContent);
      const comparacao = normalizarComparacao(texto);
      if (padroes.some((padrao) => comparacao.includes(padrao))) return texto;
    }
    return '';
  }

  // =====================================================
  // CORREÇÃO ÚNICA DE PEDIDOS PRÉ-VINCULADOS
  // CTRL + F: CORRECAO_UNICA_PEDIDOS
  // O marcador de tentativa e a fase são persistidos na mesma fila (localStorage)
  // para sobreviver à navegação de tela. Não apaga pedidos da Bluesoft sem
  // comprovar a NF e identificar o pedido exato nas duas telas.
  // =====================================================
  function chaveTentativaCorrecaoPedidos(nfKey) {
    return `${somenteNumeros(nfKey)}:correcao_unica_pedidos_itens_nao_encontrados`;
  }

  function recuperacaoPedidosDaNota(nota, estado = lerEstado()) {
    if (!nota || !estado.recuperacaoPedidos) return null;
    return somenteNumeros(estado.recuperacaoPedidos.nfKey) === somenteNumeros(nota.nfKey)
      ? estado.recuperacaoPedidos
      : null;
  }

  function passouPelaSelecaoPedidos(nota, estado = lerEstado()) {
    return Boolean(nota && somenteNumeros(nota.nfKey)
      && somenteNumeros(estado.nfKeySelecaoPedidosVisitada) === somenteNumeros(nota.nfKey));
  }

  function pedidosIdentificadosNosItensNaoEncontrados() {
    const tabela = document.querySelector('#dadosPedidosSelecionados');
    if (!tabela) return [];
    const ids = Array.from(tabela.querySelectorAll('tbody tr'))
      .flatMap((linha) => Array.from(linha.querySelectorAll('[onclick*="exibirPedido("]')))
      .map((elemento) => String(elemento.getAttribute('onclick') || '').match(/\bexibirPedido\s*\(\s*(\d+)/)?.[1] || '')
      .filter(Boolean);
    return [...new Set(ids)];
  }

  function botoesDesvincularPedido() {
    return Array.from(document.querySelectorAll(
      '#dadosPedidos tbody tr img[onclick*="desvincularPedido"]'
    )).map((elemento) => {
      const onclick = String(elemento.getAttribute('onclick') || '');
      const id = onclick.match(/\bdesvincularPedido\s*\(\s*this\s*,\s*(\d+)\s*\)/)?.[1] || '';
      return { id, elemento };
    });
  }

  // V0.5.27: o mesmo checkbox governa TODAS as pausas técnicas de pedidos.
  // A janela da nota sinaliza a falha; só a consulta controladora avança.
  // Isso impede que uma chamada aninhada em um handler finalize a próxima NF.
  function etapaTecnicaAdiavel(etapa) {
    return ['pausa_tecnica_pedidos', 'correcao_direta_pedidos_insegura',
      'pedido_unico_identidade_divergente', 'pedido_unico_inacessivel',
      'pedido_unico_local_ambiguo', 'pedido_unico_local_nao_persistiu',
      'pedido_unico_erro_local', 'pedido_unico_marcacao_nao_persistiu',
      'pedido_unico_erro_marcacao', 'pedido_busca_inconclusiva',
      'extensao_pedidos_incompativel', 'extensao_financeira_sem_resposta',
      'extensao_financeira_incompativel', 'financeiro_opcao_ausente',
      'falha_tecnica_totalizacao', 'falha_tecnica_custo',
      'extensao_divergencias_ausente', 'varredura_tecnica_encerrada',
      'erro_interno_robo'].includes(etapa);
  }

  function pausarFalhaTecnicaPedidos(mensagem) {
    const estado = lerEstado();
    if (!estado.executando || estado.pausado || !notaAtual(estado)) return;
    cancelarCadastroPre();
    // Uma única gravação: congela a nota, preserva a ação para auditoria e
    // descarta a classificação provisória ANTES de o controlador poder avançar.
    const detalhe = normalizarTexto(mensagem);
    const fila = estado.fila.map((item, i) => i === estado.indiceAtual
      ? { ...item, status: 'pausada_para_analise', detalheStatus: detalhe } : item);
    const motivo = `Falha técnica de pedidos: ${detalhe}`;
    salvarEstado({ ...estado, fila, divergenciaPendente: null, pausado: true,
      etapaAntesPausa: estado.etapa, etapa: 'pausa_tecnica_pedidos',
      mensagem: podeAdiarFalhaTecnicaPedidos()
        ? `${motivo} Adiamento automático solicitado à consulta.`
        : `${motivo} NF preservada; confira a tela e use Retomar. Não repita o X sem confirmação.` });
    registrar(motivo, 'aviso');
  }

  function bloquearAdiamentoTecnico(estado, motivo) {
    // Não drenar a fila inteira se um popup antigo permanecer aberto ou
    // se o navegador não permitir confirmar/fechar a janela controlada.
    fechamentoAdiamentoTecnico = null;
    salvarEstado({ ...estado, etapa: 'pausa_seguranca_adiamento', pausado: true,
      mensagem: `${estado.mensagem} Adiamento não realizado: ${motivo} Feche ou confira a janela do robô antes de retomar.` });
    registrar(`Adiamento técnico bloqueado por segurança: ${motivo}`, 'aviso');
    return true;
  }

  function adiarFalhaTecnicaPeloControlador(estado = lerEstado()) {
    if (paginaAtual() !== 'consulta' || !podeAdiarFalhaTecnicaPedidos() ||
        !estado.executando || !estado.pausado || !etapaTecnicaAdiavel(estado.etapa) ||
        estado.modoExecucao !== 'lancar' || estado.controladorId !== ABA_ID) return false;
    const nota = notaAtual(estado);
    const nf = somenteNumeros(nota?.nfKey);
    const exec = crfExecAtual(estado, nota);
    // Nunca pular uma operação final/varredura possivelmente em andamento.
    if (estado.liberacaoRomaneioId || exec?.autorizacao || estado.ultimaTela === 'final_romaneio' ||
        (exec?.pedidoVarredura && estado.etapa !== 'varredura_tecnica_encerrada')) {
      return bloquearAdiamentoTecnico(estado, 'Há uma liberação ou varredura que precisa ser conferida antes de fechar a janela.');
    }
    if (!nf || somenteNumeros(estado.nfKeyAtual) !== nf ||
        /a janela anterior continua aberta/i.test(normalizarComparacao(estado.mensagem))) {
      return bloquearAdiamentoTecnico(estado, 'A NF atual não é a proprietária comprovada da operação de pedidos.');
    }
    // A mensagem de janela fechada é produzida exclusivamente pelo controlador
    // após observar janelaNota.closed. Permite recuperar também uma pausa da v0.5.26
    // depois de atualizar/recarregar o Tampermonkey (a referência JS se perde).
    const fechadaComprovada = /^falha tecnica de pedidos: a janela fechou antes da confirmacao da operacao de pedidos[.!]/
      .test(normalizarComparacao(estado.mensagem));
    const popup = janelaNota;
    try {
      if (!popup && !fechadaComprovada) {
        return bloquearAdiamentoTecnico(estado, 'A referência da janela atual foi perdida; não é seguro abrir outra por cima dela.');
      }
      if (popup && !popup.closed) {
        if (popup.name !== NOME_JANELA_UNICA) {
          return bloquearAdiamentoTecnico(estado, 'A janela rastreada não é a janela exclusiva do robô.');
        }
        const id = JSON.parse(popup.sessionStorage.getItem(CHAVE_IDENTIDADE_JANELA) || 'null');
        const url = new URL(popup.location.href);
        const nfUrl = somenteNumeros(url.searchParams.get('nfKey') || url.searchParams.get('notaFiscalKey'));
        // Identidade persistente da janela, ou URL se o registro não existe.
        // Não clicamos nem aprovamos nada no popup; somente encerramos a tentativa.
        if ((id?.nfKey && somenteNumeros(id.nfKey) !== nf) || (nfUrl && nfUrl !== nf) ||
            (!id?.nfKey && nfUrl !== nf)) {
          return bloquearAdiamentoTecnico(estado, 'A janela rastreada pertence a outra NF ou não tem identidade confirmada.');
        }
        if (!podeAdiarFalhaTecnicaPedidos()) return false;
        // close() pode concluir de forma assíncrona. Não repetir cliques nem
        // avançar a fila até que o fechamento da janela seja confirmado.
        const tentativa = fechamentoAdiamentoTecnico;
        if (!tentativa || tentativa.popup !== popup || tentativa.nf !== nf || tentativa.indice !== estado.indiceAtual) {
          fechamentoAdiamentoTecnico = { popup, nf, indice: estado.indiceAtual, desde: Date.now() };
          popup.close();
        }
        if (!popup.closed) {
          if (Date.now() - fechamentoAdiamentoTecnico.desde >= TEMPO_FECHAMENTO_ADIAMENTO_MS) {
            return bloquearAdiamentoTecnico(estado, 'O navegador não confirmou o fechamento da janela após 3 segundos.');
          }
          return true;
        }
      }
    } catch (erro) {
      return bloquearAdiamentoTecnico(estado, `Não consegui confirmar/fechar a janela: ${erro.message || erro}`);
    }
    // Releitura após fechar: não consome duas notas se o estado tiver mudado.
    const atual = lerEstado();
    if (atual.indiceAtual !== estado.indiceAtual || somenteNumeros(notaAtual(atual)?.nfKey) !== nf ||
        !atual.executando || !atual.pausado || !etapaTecnicaAdiavel(atual.etapa) ||
        atual.controladorId !== ABA_ID) return true;
    if (!podeAdiarFalhaTecnicaPedidos()) return false;
    janelaNota = null;
    fechamentoAdiamentoTecnico = null;
    const detalhe = normalizarTexto(atual.etapa === 'pausa_tecnica_pedidos'
      ? (notaAtual(atual)?.detalheStatus || atual.mensagem) : atual.mensagem);
    finalizarNotaAtual('adiada_tecnica', `Adiada para revisão futura (falha técnica): ${detalhe}`, { marcarVerificada: false, falhaTecnica: true });
    return true;
  }

  function registrarFalhaCorrecaoPedidos(mensagem, comprovada = false) {
    if (!comprovada) { pausarFalhaTecnicaPedidos(mensagem); return; }
    registrarDivergenciaNota('sem_pedido');
    abortarAutomaticamente(`Correção de pedidos: ${mensagem}`);
  }

  function tratarItensNaoEncontrados() {
    const linhas = Array.from(document.querySelectorAll('#tabelaItensNaoPedidos tbody tr'));
    if (!linhas.length) return;

    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;
    const chaveTentativa = chaveTentativaCorrecaoPedidos(nota.nfKey);
    const recuperacao = recuperacaoPedidosDaNota(nota, estado);

    const descricoes = linhas
      .map((linha) => normalizarTexto(linha.querySelector('td:nth-child(3)')?.textContent))
      .filter(Boolean)
      .slice(0, 2);
    const complemento = descricoes.length ? ` Exemplo: ${descricoes.join(' · ')}.` : '';
    const descricaoProblema = `A Bluesoft mostrou ${linhas.length} item(ns) não encontrado(s) no(s) pedido(s) selecionado(s).${complemento}`;

    // Ao clicar Voltar, a Bluesoft pode manter por instantes este mesmo DOM.
    // Não confundir a tela antiga com uma segunda tentativa.
    const chaveVoltar = `${nota.nfKey}:recuperacao_pedidos:voltar`;
    if (recuperacao?.fase === 'voltando'
      && estado.acaoAtual === chaveVoltar
      && estado.acaoDocumentoId === ABA_ID) return;

    if (passouPelaSelecaoPedidos(nota, estado)) {
      registrarFalhaCorrecaoPedidos(
        `Itens não encontrados depois de passar pela seleção de pedidos; não desfazerei o vínculo. ${descricaoProblema}`, true
      );
      return;
    }

    if (Number(estado.tentativas[chaveTentativa] || 0) >= 1) {
      registrarFalhaCorrecaoPedidos(
        `A tela de itens não encontrados reapareceu depois da única correção permitida. ${descricaoProblema}`
      );
      return;
    }

    const pedidos = pedidosIdentificadosNosItensNaoEncontrados();
    if (!pedidos.length) {
      registrarFalhaCorrecaoPedidos(
        `Não foi possível identificar com segurança os pedidos selecionados para desfazer o vínculo. ${descricaoProblema}`
      );
      return;
    }

    const botaoVoltar = document.querySelector(
      'button[onclick*="visualizarItensNaoPedidos.voltarParaPedidos"]'
    );
    const assinatura = `${nota.nfKey}|${pedidos.join(',')}|${linhas.length}|${Boolean(botaoVoltar)}`;
    if (!ficouEstavel('correcao_pedidos_itens_nao_encontrados', assinatura, 900)) return;
    if (!botaoPronto(botaoVoltar)) {
      registrarFalhaCorrecaoPedidos(
        `Não foi possível encontrar o botão Voltar disponível. ${descricaoProblema}`
      );
      return;
    }

    // O marcador ANTECEDE o clique para impedir múltiplas desvinculações
    // mesmo se o navegador recarregar imediatamente.
    salvarEstado({
      ...estado,
      tentativas: { ...estado.tentativas, [chaveTentativa]: 1 },
      recuperacaoPedidos: {
        nfKey: somenteNumeros(nota.nfKey),
        fase: 'voltando',
        pedidosOriginais: pedidos,
        pedidosRemocaoSolicitada: [],
        pedidoPendente: '',
        iniciadaEm: Date.now(),
      },
    });
    solicitarAcao(
      chaveVoltar,
      'correcao_pedidos_voltar',
      `Itens não encontrados com pedido(s) ${pedidos.join(',')}; voltando uma vez para desvincular e tentar nova análise.`,
      botaoVoltar,
    );
  }

  function tratarDesvinculacaoCorretivaDePedidos() {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    const recuperacao = recuperacaoPedidosDaNota(nota, estado);
    if (!recuperacao || !['voltando', 'desvinculando'].includes(recuperacao.fase)) return false;
    const formPedidosVinculados = document.querySelector('#formExibePedidos');
    if (!formPedidosVinculados) return false;
    const nfForm = somenteNumeros(formPedidosVinculados.querySelector('input[name="nfKey"], input[name="notaFiscalKey"]')?.value);
    if (nfKeyDaPagina() !== somenteNumeros(nota.nfKey) || (nfForm && nfForm !== somenteNumeros(nota.nfKey))) {
      pausarFalhaTecnicaPedidos('Identidade da NF não confirmada na tela de desvinculação.');
      return true;
    }
    if (carregamentoVisivel()) return true;
    const botoes = botoesDesvincularPedido();
    const idsVisiveis = botoes.map((item) => item.id);
    const originais = recuperacao.pedidosOriginais || [];
    const solicitados = recuperacao.pedidosRemocaoSolicitada || [];
    const pendente = recuperacao.pedidoPendente || '';

    // Proteção: nunca clicar X se algum ID não corresponder aos pedidos que
    // a própria tela anterior declarou vinculados à mesma NF.
    if (botoes.some((item) => !item.id || !originais.includes(item.id))) {
      registrarFalhaCorrecaoPedidos(
        'A lista de pedidos vinculados não corresponde à tela anterior. Nenhum pedido adicional foi removido.'
      );
      return true;
    }

    if (pendente && idsVisiveis.includes(pendente)) {
      // Aguardando AJAX/navegação comprovar a retirada do pedido clicado.
      // O watchdog específico da recuperação cobre até 60 segundos.
      return true;
    }

    if (pendente && !idsVisiveis.includes(pendente)) {
      // O desaparecimento temporário do X não comprova a remoção.
      const linhas = Array.from(document.querySelectorAll('#dadosPedidos tbody tr')).filter(l => l.querySelector('td'));
      if (linhas.length !== botoes.length || !document.querySelector('#dadosPedidos')) return true;
      if (!ficouEstavel('correcao_pedidos_confirmar_x', `${nota.nfKey}|${pendente}|${idsVisiveis.join(',')}|${linhas.length}`, 1200)) return true;
      salvarEstado({
        ...estado,
        acaoAtual: '',
        acaoSolicitadaEm: 0,
        recuperacaoPedidos: { ...recuperacao, fase: 'desvinculando', pedidoPendente: '', aguardandoDesde: Date.now() },
      });
      registrar(`A Bluesoft deixou de exibir o pedido ${pendente} entre os vinculados.`, 'info');
      return true;
    }

    if (botoes.some(item => solicitados.includes(item.id))) return true; // retirada anterior ainda não comprovada
    const proximo = botoes.find((item) => !solicitados.includes(item.id));
    if (proximo) {
      const assinatura = `${nota.nfKey}|${idsVisiveis.join(',')}|${solicitados.join(',')}`;
      if (!ficouEstavel('correcao_pedidos_desvincular', assinatura, 700)) return true;
      if (!botaoPronto(proximo.elemento)) return true;

      salvarEstado({
        ...estado,
        recuperacaoPedidos: {
          ...recuperacao,
          fase: 'desvinculando',
          pedidoPendente: proximo.id,
          aguardandoDesde: Date.now(),
          pedidosRemocaoSolicitada: [...solicitados, proximo.id],
        },
      });
      solicitarAcao(
        `${nota.nfKey}:recuperacao_pedidos:desvincular:${proximo.id}`,
        'correcao_pedidos_desvincular',
        `Desvinculando pedido ${proximo.id} pelo X nativo da Bluesoft.`,
        proximo.elemento,
      );
      return true;
    }

    // Se as linhas reaparecerem após clicar no X, não tentar excluir o mesmo
    // pedido indefinidamente.
    if (botoes.length) {
      // Aguarda o watchdog da correção; nunca repete o X.
      return true;
    }

    // Não assumir que a ausência de X prova a exclusão: a linha pode ter
    // voltado sem o ícone, ou o HTML ainda pode estar se montando.
    const naoSolicitados = originais.filter((id) => !solicitados.includes(id));
    const linhasRestantes = Array.from(document.querySelectorAll('#dadosPedidos tbody tr'))
      .filter((linha) => Boolean(linha.querySelector('td')));
    if (naoSolicitados.length || linhasRestantes.length) {
      // Aguarda a montagem completa da lista até o limite específico.
      return true;
    }

    // Nem todo retorno navega automaticamente após excluir a última linha.
    // Caso permaneça em "Pedidos vinculados", usar a ação oficial de voltar
    // à seleção, sem marcar pedido manualmente.
    const botaoVincularOutros = Array.from(document.querySelectorAll('button'))
      .find((botao) => String(botao.getAttribute('onclick') || '').includes('vincularOutrosPedidos'));
    if (botaoVincularOutros && ficouEstavel('correcao_pedidos_vincular_outros',
      `${nota.nfKey}|${solicitados.join(',')}`, 700)) {
      const chaveRetorno = `${nota.nfKey}:recuperacao_pedidos:voltar_selecao`;
      if (estado.acaoAtual !== chaveRetorno && botaoPronto(botaoVincularOutros)) salvarEstado({ ...estado, recuperacaoPedidos: { ...recuperacao, aguardandoDesde: Date.now() } });
      solicitarAcao(
        chaveRetorno,
        'correcao_pedidos_voltar_selecao',
        'Pedidos originais removidos; voltando à seleção para a extensão analisar novamente.',
        botaoVincularOutros,
      );
      return true;
    }

    // Sem caminho de retorno, o watchdog pausa sem avançar a fila.
    return true;
  }

  function conferirRetornoASelecaoAposCorrecao() {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    const recuperacao = recuperacaoPedidosDaNota(nota, estado);
    if (!recuperacao || !['voltando', 'desvinculando'].includes(recuperacao.fase)) return true;

    if (carregamentoVisivel() || !document.querySelector('#formPedidos #btnVincular') || nfKeyDaPagina() !== somenteNumeros(nota.nfKey)) return false;
    if (botoesDesvincularPedido().length || document.querySelector('#formExibePedidos #dadosPedidos tbody tr td')) return false;
    if (!ficouEstavel('retorno_selecao_correcao', `${nota.nfKey}|${recuperacao.pedidoPendente || ''}`, 1200)) return false;
    const originais = recuperacao.pedidosOriginais || [];
    const solicitados = recuperacao.pedidosRemocaoSolicitada || [];
    const naoDesvinculados = originais.filter((id) => !solicitados.includes(id));
    if (naoDesvinculados.length) {
      // V0.5.24 — a Bluesoft pode tentar o único pedido automaticamente,
      // mostrar itens não encontrados e retornar à seleção sem criar vínculo.
      // Só essa combinação comprovada dispensa o X; não é uma liberação geral.
      const nfEsperada = somenteNumeros(nota.nfKey);
      const chaveVoltar = `${nota.nfKey}:recuperacao_pedidos:voltar`;
      const form = document.querySelector('#formPedidos');
      const campos = Array.from(form?.querySelectorAll('input[name="pedidoKeys"]') || []);
      const valor = String(campos[0]?.value || '').trim();
      const numero = valor.split('|')[0];
      const nfForm = somenteNumeros(form?.querySelector('input[name="nfKey"], input[name="notaFiscalKey"]')?.value);
      const analise = form?.querySelector('#bsa-status-analise-pedidos');
      const retornoUnico = recuperacao.fase === 'voltando'
        && (estado.acaoAtual === chaveVoltar || recuperacao.pedidoUnicoRejeitado === numero)
        && Number(estado.tentativas?.[chaveTentativaCorrecaoPedidos(nota.nfKey)] || 0) === 1
        && !passouPelaSelecaoPedidos(nota, estado)
        && originais.length === 1 && solicitados.length === 0 && !recuperacao.pedidoPendente
        && !document.querySelector('#formExibePedidos, #formExibeItensNaoPedidos, [onclick*="desvincularPedido("]')
        && form?.querySelector('#dadosPedidos') && campos.length === 1
        && campos[0].type === 'checkbox' && /^\d+$/.test(numero) && numero === originais[0]
        && (!nfForm || nfForm === nfEsperada);
      if (retornoUnico) {
        // Aguardar a extensão reconhecer a grade atual. O marcador manual
        // representa o pedido único mesmo quando o checkbox está desmarcado.
        if (mensagemErroVisivel() || erroFatalDaPagina()) {
          pausarFalhaTecnicaPedidos('A Bluesoft exibiu erro no retorno do pedido único.');
          return false;
        }
        if (!analise || analise.dataset.finalizado !== '1') return false;
        const provaManual = analise.dataset.tipo === 'manual'
          && analise.dataset.bsaProtocoloPedidos === '2'
          && analise.dataset.nfKey === nfEsperada
          && analise.dataset.quantidadeSelecionados === '1'
          && analise.dataset.pedidosSelecionados === valor;
        if (provaManual) {
          const assinaturaUnico = `${nfEsperada}|${valor}|${analise.dataset.finalizadoEm || ''}|${campos[0].checked}`;
          if (!ficouEstavel('retorno_pedido_unico_rejeitado', assinaturaUnico, 1200)) return false;
          // Mantém a prova para Retomar após pausa por AutoAbortar desligado,
          // que limpa acaoAtual. Revalida a grade inteira antes de qualquer aborto.
          salvarEstado({ ...estado, recuperacaoPedidos: { ...recuperacao, pedidoUnicoRejeitado: numero } });
          registrar(`Pedido único ${numero}: retorno direto após itens não encontrados, sem vínculo para desvincular. Não repetirei a seleção.`, 'info');
          registrarFalhaCorrecaoPedidos(`Sem pedido: único pedido disponível (${numero}) já rejeitado pela Bluesoft por itens não encontrados.${Number.isSafeInteger(recuperacao.itensNaoEncontrados)&&recuperacao.itensNaoEncontrados>0?` A Bluesoft mostrou ${recuperacao.itensNaoEncontrados} item(ns) não encontrado(s) no(s) pedido(s) selecionado(s).`:''}`, true);
          return false; // jamais continuar para a vinculação manual
        }
      }
      registrarFalhaCorrecaoPedidos(
        `A Bluesoft abriu a seleção antes de pedir a desvinculação de todos os pedidos: ${naoDesvinculados.join(',')}.`
      );
      return false;
    }

    salvarEstado({
      ...estado,
      recuperacaoPedidos: { ...recuperacao, fase: 'nova_selecao', pedidoPendente: '' },
    });
    registrar(`Retorno à seleção após desvincular ${solicitados.join(',')}; aguardando análise automática da extensão.`, 'info');
    return true;
  }

  // =====================================================
  // PROSSEGUIR COM REGRAS DIFERENTES — UMA ÚNICA TENTATIVA
  // =====================================================
  function mensagemBloqueioRegraDiferenteVisivel() {
    const trechoEsperado = normalizarComparacao(
      'Há divergências entre o lançamento da nota e a regra encontrada por este lançamento. Favor verificar as divergências antes de avançar com o lançamento',
    );

    const seletores = [
      '.errorBox li',
      '.warningBox li',
      '.alert-danger',
      '.alert-warning',
      '.alert-error',
      '.ui-state-error',
      '.validation-summary-errors li',
    ];

    const elementos = seletores.flatMap((seletor) => (
      Array.from(document.querySelectorAll(seletor)).filter(elementoVisivel)
    ));

    for (const elemento of elementos) {
      const texto = normalizarTexto(elemento.textContent);
      if (normalizarComparacao(texto).includes(trechoEsperado)) return texto;
    }

    // Fallback para versões da Bluesoft que montem a mensagem fora das caixas
    // tradicionais. A frase é longa e específica o bastante para ser segura.
    const textoPagina = normalizarTexto(document.body?.innerText || '');
    if (normalizarComparacao(textoPagina).includes(trechoEsperado)) {
      return 'Há divergências entre o lançamento da nota e a regra encontrada por este lançamento. Favor verificar as divergências antes de avançar com o lançamento.';
    }

    return '';
  }

  function tratarProsseguirComRegraDiferente() {
    if (document.querySelector('#divergenciasRegrasFiscais')) registrarDivergenciaNota('fiscal');
    const botao = document.querySelector('#btnProsseguirComRegraDiferente');
    const area = document.querySelector('#divergenciasRegrasFiscais');
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota || !botao || !area) return;

    const chaveTentativa = `${nota.nfKey}:regra_diferente_ja_prosseguiu`;
    const chaveAcao = `${nota.nfKey}:regra_diferente:prosseguir`;
    const jaTentou = Number(estado.tentativas[chaveTentativa] || 0) >= 1;

    // Esta mensagem significa que a própria Bluesoft recusou o avanço mesmo
    // depois do clique. Não repetimos e não pausamos: abortamos só esta NF.
    const mensagemBloqueio = mensagemBloqueioRegraDiferenteVisivel();
    if (mensagemBloqueio) {
      abortarAutomaticamente(
        `A Bluesoft recusou "Prosseguir com regras diferentes": ${mensagemBloqueio}`,
      );
      return;
    }

    if (jaTentou) {
      // Logo após o primeiro clique a tela antiga ainda pode ficar viva por
      // alguns instantes. Enquanto a navegação está realmente em andamento,
      // apenas aguardamos. Se ela não sair em 15 s, consideramos que falhou.
      const cliqueAindaSaindoDestaTela = estado.acaoAtual === chaveAcao
        && estado.acaoDocumentoId === ABA_ID;

      if (cliqueAindaSaindoDestaTela) {
        const decorrido = Date.now() - Number(estado.acaoSolicitadaEm || 0);
        if (decorrido < 15000) return;

        abortarAutomaticamente(
          'A Bluesoft permaneceu na tela "Prosseguir com regras diferentes" mesmo após a única tentativa permitida.',
        );
        return;
      }

      // Se já houve navegação para o começo e o fluxo inteiro trouxe a NF
      // novamente até esta mesma tela, a tentativa não resolveu o conflito.
      abortarAutomaticamente(
        'A tela "Prosseguir com regras diferentes" reapareceu depois de já ter sido usada uma vez.',
      );
      return;
    }

    const assinatura = [
      normalizarTexto(area.textContent).slice(0, 1800),
      botao.disabled,
      normalizarTexto(botao.textContent),
    ].join('|');

    if (!ficouEstavel('divergencia_regras_fiscais_regra_diferente', assinatura, 1800)) return;
    crfAcumular('fiscal','Regra fiscal diferente: avanço solicitado somente para análise.');

    const clicou = solicitarAcao(
      chaveAcao,
      'divergencia_regras_fiscais_regra_diferente',
      'Divergência fiscal com opção "Prosseguir com regras diferentes"; clicando uma única vez e aguardando a Bluesoft reiniciar o fluxo.',
      botao,
    );
    if (!clicou) return;

    alterarEstado((atual) => ({
      ...atual,
      tentativas: {
        ...atual.tentativas,
        [chaveTentativa]: 1,
      },
    }));
  }

  // Use Ctrl + F e procure por: TRATAR DIVERGENCIAS DE REGRAS FISCAIS
  function tratarDivergenciaRegrasFiscais() {
    if (document.querySelector('.legenda-cores-divergencia-regra-fiscal')) registrarDivergenciaNota('fiscal');
    const botao = document.querySelector('#btnReprocessarPedidos');
    const legenda = document.querySelector('.legenda-cores-divergencia-regra-fiscal');
    const conflitos = document.querySelectorAll('.conflitoRegra').length;
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota || !botao || !legenda) return;

    const chaveTentativa = `${nota.nfKey}:regra_fiscal_ja_reprocessada`;
    const chaveAcao = `${nota.nfKey}:regra_fiscal:reprocessar_pedidos`;
    const jaReprocessou = Number(estado.tentativas[chaveTentativa] || 0) >= 1;

    if (jaReprocessou) {
      // No pequeno intervalo entre o clique e a navegação, a tela antiga ainda
      // pode continuar visível. Neste mesmo documento apenas aguardamos. Se a
      // tela reaparecer depois da navegação, a tentativa realmente falhou.
      const cliqueAindaSaindoDestaTela = estado.acaoAtual === chaveAcao
        && estado.acaoDocumentoId === ABA_ID;
      if (cliqueAindaSaindoDestaTela) return;

      abortarAutomaticamente(
        'As divergências de regras fiscais reapareceram mesmo depois de reprocessar todos os pedidos uma vez.',
      );
      return;
    }

    const assinatura = `${conflitos}|${normalizarTexto(legenda.textContent)}|${botao.disabled}`;
    if (!ficouEstavel('divergencia_regras_fiscais', assinatura, 1800)) return;

    const clicou = solicitarAcao(
      chaveAcao,
      'divergencia_regras_fiscais_reprocessar',
      `Foram detectados ${conflitos || 1} conflito(s) de regra fiscal; clicando uma única vez em Reprocessar Todos os Pedidos.`,
      botao,
    );
    if (!clicou) return;

    alterarEstado((atual) => ({
      ...atual,
      tentativas: {
        ...atual.tentativas,
        [chaveTentativa]: 1,
      },
    }));
  }

  function tratarDadosBasicos() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('dados_basicos_prosseguir', erro);
      return;
    }

    const cfop = document.querySelector('#cfopSelecionadoKey');
    const origem = document.querySelector('#compraDeMercadoriaNacionalizada');
    const botao = document.querySelector('#btnProsseguir');

    // A extensão pode precisar corrigir uma data de saída futura usando
    // alterarDados.action (AJAX). Enquanto esse salvamento estiver em curso,
    // NUNCA enviamos o Prosseguir para a mesma NotaFiscal.
    const raiz = document.documentElement;
    const statusDataSaida = String(raiz.dataset.bsaDataSaidaStatus || '').trim().toLowerCase();
    const detalheDataSaida = normalizarTexto(raiz.dataset.bsaDataSaidaDetalhe || '');
    const dataSaidaAlteradaAutomaticamente = raiz.dataset.bsaDataSaidaAlterada === '1';

    if (['alterando', 'aguardando', 'salvando'].includes(statusDataSaida)) {
      return;
    }

    if (statusDataSaida === 'erro') {
      falharEFechar(
        'dados_basicos_data_saida',
        detalheDataSaida || 'A extensão não conseguiu confirmar a alteração da data de saída.',
      );
      return;
    }

    const elementosAssinatura = [
      document.querySelector('#dataEmissaoText'),
      document.querySelector('#dataSaidaText'),
      document.querySelector('#dataRecebimentoText'),
      cfop,
      origem,
      botao,
    ];
    const assinaturaDataSaida = [
      statusDataSaida,
      raiz.dataset.bsaDataSaidaAlvo || '',
      raiz.dataset.bsaDataSaidaProntoEm || '',
      raiz.dataset.bsaDataSaidaAlterada || '',
    ].join('|');
    const assinatura = `${assinaturaElementos(elementosAssinatura)}¦dataSaida:${assinaturaDataSaida}`;

    // Quando a extensão realmente ALTEROU a data, damos uma janela maior depois
    // da confirmação do AJAX. Isso evita uma segunda requisição concorrente na
    // mesma Conversation/Hibernate da NotaFiscal.
    const tempoEstabilidade = dataSaidaAlteradaAutomaticamente && statusDataSaida === 'pronto'
      ? 5500 // AJAX de data de saída exige espera maior para evitar concorrência
      : 1800;

    if (carregamentoVisivel() || !botao || !ficouEstavel('dados_basicos', assinatura, tempoEstabilidade)) return;

    const cfopSelecionado = Number(somenteNumeros(cfop?.value)) > 0;
    const textoOrigem = normalizarComparacao(origem?.selectedOptions?.[0]?.textContent || '');
    const origemSelecionada = !origem || (
      String(origem.value) !== ''
      && !textoOrigem.includes('selecione')
      && !textoOrigem.includes('definir origem')
    );
    if (!cfopSelecionado || !origemSelecionada) {
      abortarAutomaticamente('A origem da mercadoria não veio selecionada; nenhuma seleção automática foi feita.');
      return;
    }

    const nota = notaAtual();
    solicitarAcao(
      `${nota.nfKey}:dados_basicos:prosseguir`,
      'dados_basicos_prosseguir',
      dataSaidaAlteradaAutomaticamente
        ? 'Data de saída alterada e confirmada; aguardamos a Bluesoft estabilizar e agora vamos Prosseguir.'
        : 'Dados básicos e datas estabilizados; clicando em Prosseguir.',
      botao,
    );
  }

  // =====================================================
  // RODAPÉ / CÁLCULO DO IMPOSTO — VARIAÇÃO SEM SELEÇÃO DE CFOP
  // =====================================================
  function tratarRodapeCalculoImposto() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('rodape_calculo_imposto_prosseguir', erro);
      return;
    }

    const form = document.querySelector('#formRodape[action*="preencheRodape"]');
    const botao = document.querySelector('#btnProsseguir[onclick*="prosseguirDoPreencheRodape"]');
    if (!form || !botao || carregamentoVisivel()) return;

    // A extensão de recebimento também pode corrigir uma data de saída futura
    // nesta variação. Não podemos disparar Prosseguir enquanto alterarDados.action
    // ainda estiver salvando a mesma NF.
    const raiz = document.documentElement;
    const statusDataSaida = String(raiz.dataset.bsaDataSaidaStatus || '').trim().toLowerCase();
    const detalheDataSaida = normalizarTexto(raiz.dataset.bsaDataSaidaDetalhe || '');
    const dataSaidaAlteradaAutomaticamente = raiz.dataset.bsaDataSaidaAlterada === '1';

    if (['alterando', 'aguardando', 'salvando'].includes(statusDataSaida)) return;

    if (statusDataSaida === 'erro') {
      falharEFechar(
        'rodape_calculo_imposto_data_saida',
        detalheDataSaida || 'A extensão não conseguiu confirmar a alteração da data de saída.',
      );
      return;
    }

    const camposPrincipais = [
      document.querySelector('#baseCalculoIcms'),
      document.querySelector('#valorIcms'),
      document.querySelector('#baseCalculoIcmsSt'),
      document.querySelector('#valorCalculoIcmsSt'),
      document.querySelector('#tipoFreteKey'),
      document.querySelector('#valorDoFrete'),
      document.querySelector('#valorTotalProdutos'),
      document.querySelector('#valorTotalNota'),
      botao,
    ].filter(Boolean);

    const assinatura = [
      assinaturaElementos(camposPrincipais),
      `dataSaida:${statusDataSaida}`,
      raiz.dataset.bsaDataSaidaAlvo || '',
      raiz.dataset.bsaDataSaidaProntoEm || '',
      raiz.dataset.bsaDataSaidaAlterada || '',
    ].join('¦');

    const tempoEstabilidade = dataSaidaAlteradaAutomaticamente && statusDataSaida === 'pronto'
      ? 5500 // AJAX de data de saída exige espera maior para evitar concorrência
      : 1800;

    if (!ficouEstavel('rodape_calculo_imposto', assinatura, tempoEstabilidade)) return;

    const nota = notaAtual();
    if (!nota) return;

    solicitarAcao(
      `${nota.nfKey}:rodape_calculo_imposto:prosseguir`,
      'rodape_calculo_imposto_prosseguir',
      dataSaidaAlteradaAutomaticamente
        ? 'Cálculo do imposto estabilizado após a correção da data; clicando em Prosseguir.'
        : 'Cálculo do imposto estabilizado; clicando em Prosseguir.',
      botao,
    );
  }

  function tratarFrete() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('frete_prosseguir', erro);
      return;
    }
    const form = document.querySelector('#formConhecimentoTransporte');
    const botao = document.querySelector('#botaoProsseguir');
    if (!form || !botao || carregamentoVisivel()) return;
    const campos = Array.from(form.querySelectorAll('input, select, textarea'));
    const assinatura = assinaturaElementos([...campos, botao]);
    if (!ficouEstavel('frete', assinatura, 1600)) return;

    const nota = notaAtual();
    solicitarAcao(
      `${nota.nfKey}:frete:prosseguir`,
      'frete_prosseguir',
      'Dados do frete estabilizados; clicando em Prosseguir sem alterar campos.',
      botao,
    );
  }

  // =====================================================
  // PEDIDO ÚNICO APÓS DESVINCULAÇÃO (OU NA SELEÇÃO NORMAL)
  // CTRL + F: PEDIDO_UNICO_SELECAO_MANUAL
  // O analisador da outra extensão pode declarar tipo="manual" quando
  // há exatamente uma alternativa. Isso não significa que a caixa
  // de pedido foi efetivamente marcada, como o HTML de 17/11/2026
  // comprovou. Nesta situação, o robô pode selecionar APENAS o único
  // pedido disponível; com vários pedidos não escolhe arbitrariamente.
  // =====================================================
  function vincularPedidoUnicoComMarcadorManual(analise, checkboxes, botao) {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota || checkboxes.length !== 1) return false;

    const nfEsperada = somenteNumeros(nota.nfKey);
    const nfNoMarcador = somenteNumeros(analise.dataset.nfKey || '');
    const nfNaPagina = somenteNumeros(nfKeyDaPagina());
    if ((nfNoMarcador && nfNoMarcador !== nfEsperada)
      || (nfNaPagina && nfNaPagina !== nfEsperada)) {
      pausarAutomacao(
        'Seleção de pedido único pertence a uma NF diferente da fila; nenhum pedido foi marcado.',
        'pedido_unico_identidade_divergente',
      );
      return true;
    }

    const pedido = checkboxes[0];
    const valorPedido = normalizarTexto(pedido?.value || '');
    const pedidoNumero = valorPedido.split('|')[0];
    if (!/^[0-9]+$/.test(pedidoNumero)
      || pedido.disabled || !elementoVisivel(pedido)) {
      pausarAutomacao(
        'A Bluesoft apresentou um pedido único, mas não foi possível confirmar uma caixa de seleção disponível.',
        'pedido_unico_inacessivel',
      );
      return true;
    }

    // PedidoKeys = pedido|divisao|localEntrega|... segundo a tela capturada.
    // Se o formulário tem opções de entrega, devemos identificar a que
    // corresponde ao pedido; jamais escolher arbitrariamente uma loja.
    const radios = Array.from(document.querySelectorAll(
      '#formPedidos input[type="radio"][name="localEntregaKey"]'
    ));
    const codigoEntrega = valorPedido.split('|')[2] || '';
    const correspondentes = radios.filter((radio) => String(radio.value) === codigoEntrega);
    const radio = correspondentes.length === 1
      ? correspondentes[0]
      : radios.length === 1 ? radios[0] : null;
    if (radios.length && !radio) {
      pausarAutomacao(
        `Pedido único ${pedidoNumero}, mas o local de entrega não pôde ser identificado sem ambiguidade.`,
        'pedido_unico_local_ambiguo',
      );
      return true;
    }

    const faseCorrecao = recuperacaoPedidosDaNota(nota, estado)?.fase || 'selecao_inicial';
    const assinaturaFase = `${nfEsperada}:${faseCorrecao}:${valorPedido}`;
    const tentativas = estado.tentativas || {};

    if (radio && !radio.checked) {
      const chave = `${assinaturaFase}:local_entrega`;
      if (Number(tentativas[chave] || 0) >= 2) {
        pausarAutomacao(
          `Não consegui manter selecionado o local de entrega do pedido ${pedidoNumero}.`,
          'pedido_unico_local_nao_persistiu',
        );
        return true;
      }
      if (!ficouEstavel('pedido_unico_local_entrega', `${assinaturaFase}|${radio.value}`, 500)) return true;
      if (!botaoPronto(radio)) return true;
      salvarEstado({
        ...estado,
        tentativas: { ...tentativas, [chave]: Number(tentativas[chave] || 0) + 1 },
        etapa: 'pedido_unico_local_entrega',
        mensagem: `Pedido único ${pedidoNumero}: selecionando local de entrega ${radio.value}.`,
      });
      registrar(`Pedido único ${pedidoNumero}: selecionando local de entrega ${radio.value}.`, 'info');
      try {
        clicarElemento(radio);
      } catch (erro) {
        pausarAutomacao(`Falha ao marcar o local de entrega do pedido ${pedidoNumero}: ${erro.message || erro}.`,
          'pedido_unico_erro_local');
      }
      return true;
    }

    if (!pedido.checked) {
      const chave = `${assinaturaFase}:marcar_pedido`;
      if (Number(tentativas[chave] || 0) >= 2) {
        pausarAutomacao(
          `A caixa do pedido único ${pedidoNumero} continuou desmarcada após duas tentativas.`,
          'pedido_unico_marcacao_nao_persistiu',
        );
        return true;
      }
      if (!ficouEstavel('pedido_unico_marcacao', `${assinaturaFase}|${radio?.checked ?? 'sem_radio'}`, 450)) return true;
      if (!botaoPronto(pedido)) return true;
      salvarEstado({
        ...estado,
        tentativas: { ...tentativas, [chave]: Number(tentativas[chave] || 0) + 1 },
        etapa: 'pedido_unico_marcando',
        mensagem: `Pedido único ${pedidoNumero}: marcando a caixa para vincular.`,
      });
      registrar(`Marcando o único pedido disponível ${pedidoNumero}.`, 'info');
      try {
        clicarElemento(pedido);
      } catch (erro) {
        pausarAutomacao(`Falha ao marcar o pedido ${pedidoNumero}: ${erro.message || erro}.`,
          'pedido_unico_erro_marcacao');
      }
      return true;
    }

    // Checkbox e loja precisam continuar selecionados após os eventos
    // nativos. O status "manual" e o contador antigo não substituem
    // a confirmação de que o checkbox real está marcado.
    if (radio && !radio.checked) return true;
    if (!botaoPronto(botao)) return true;
    const assinatura = [assinaturaFase, pedido.checked, radio?.checked ?? true,
      analise.dataset.tipo || '', analise.dataset.finalizado || '', botao.disabled].join('|');
    if (!ficouEstavel('pedido_unico_pronto_para_vincular', assinatura, 850)) return true;

    solicitarAcao(
      `${nfEsperada}:pedidos:vincular`,
      'selecao_pedidos',
      `Pedido único ${pedidoNumero} selecionado e conferido; clicando em Vincular pedido(s).`,
      botao,
    );
    return true;
  }

  // CRF 0.5.43: seleção manual real não é ausência de pedido nem prova comercial.
  // Preserva a escolha do usuário e entrega a validação ao fluxo nativo.
  function validarMarcacaoManualCRF(analise, selecionados, radios) {
    if (analise.dataset.bsaProtocoloPedidos !== '2' || analise.dataset.finalizado !== '1') return 'Resultado manual não finalizado pelo protocolo CRF.';
    if (!selecionados.length) return 'Nenhum pedido está efetivamente marcado.';
    const valores = selecionados.map(c => String(c.value || ''));
    if (analise.dataset.quantidadeSelecionados !== String(selecionados.length) ||
        analise.dataset.pedidosSelecionados !== valores.join(',')) return 'A marcação atual difere da seleção manual registrada pela extensão.';
    const lojas = new Set();
    const chaves = new Set();
    for (const c of selecionados) {
      if (!c.checked || c.type !== 'checkbox' || c.disabled || !elementoVisivel(c) || c.dataset.bsaIgnorado === '1') return 'Há pedido marcado indisponível ou ignorado.';
      const partes = String(c.value).split('|');
      if (partes.length < 4 || !partes.slice(0,4).every(x => /^\d+$/.test(x) && Number(x)>0)) return 'Identidade do pedido, entrega, loja ou tipo não confirmada.';
      const chave = partes.slice(0,4).join('|');
      if (chaves.has(chave)) return 'Pedido/entrega duplicado na seleção.';
      chaves.add(chave); lojas.add(partes[2]);
    }
    if (lojas.size !== 1) return 'Pedidos marcados para lojas diferentes.';
    if (radios.length) {
      const marcados = radios.filter(r => r.checked);
      if (marcados.length !== 1 || marcados[0].disabled || !lojas.has(String(marcados[0].value))) return 'Confirme o local de entrega selecionado.';
    }
    return '';
  }

  function tratarSelecaoPedidos() {
    if (!conferirRetornoASelecaoAposCorrecao()) return;
    const estadoSelecao = lerEstado();
    const notaSelecao = notaAtual(estadoSelecao);
    if (!notaSelecao) return;
    if (!passouPelaSelecaoPedidos(notaSelecao, estadoSelecao)) {
      salvarEstado({ ...estadoSelecao, nfKeySelecaoPedidosVisitada: somenteNumeros(notaSelecao.nfKey) });
      registrar('Seleção de pedidos visitada nesta NF; vínculos posteriores não serão desfeitos.', 'info');
    }
    const erro = mensagemErroVisivel();
    if (erro) {
      pausarFalhaTecnicaPedidos(`A Bluesoft exibiu erro na seleção: ${erro}`);
      return;
    }
    const analise = document.querySelector('#bsa-status-analise-pedidos');
    if (!analise) {
      if (ficouEstavel('aguardando_analise_pedidos', 'sem_resultado', TEMPO_MAXIMO_INICIAR_ANALISE_PEDIDOS)) {
        pausarFalhaTecnicaPedidos('A extensão de pedidos não iniciou a análise em 12 segundos.');
      }
      return;
    }

    if(analise.dataset.crfProtocolo!=='2'){pausarAutomacao('Extensão de pedidos com protocolo incompatível. Seleção não autorizada.', 'extensao_pedidos_incompativel');return;}
    const tipo = normalizarComparacao(analise.dataset.tipo || '');
    const mensagem = normalizarTexto(analise.textContent);
    const nfEsperada = somenteNumeros(notaSelecao.nfKey);
    const nfMarcador = somenteNumeros(analise.dataset.nfKey);
    const nfTela = nfKeyDaPagina();
    const nfForm = somenteNumeros(document.querySelector('#formPedidos input[name="nfKey"], #formPedidos input[name="notaFiscalKey"]')?.value);
    if ((nfForm && nfForm !== nfEsperada) || nfMarcador !== nfEsperada || nfTela !== nfEsperada) {
      if (ficouEstavel('identidade_analise_pedidos', `${nfEsperada}|${nfMarcador}|${nfTela}`, 1500)) {
        pausarFalhaTecnicaPedidos(`Contexto inconsistente: fila ${nfEsperada}, tela ${nfTela || '?'}, análise ${nfMarcador || '?'}.`);
      }
      return;
    }
    const checkboxes = Array.from(document.querySelectorAll('#formPedidos input[name="pedidoKeys"]'));
    const selecionados = checkboxes.filter((campo) => campo.checked);
    const botao = document.querySelector('#btnVincular');
    const possuiMarcadorFinal = analise.hasAttribute('data-finalizado');
    const finalizado = possuiMarcadorFinal
      ? analise.dataset.finalizado === '1'
      : ['ok', 'erro', 'erro_tecnico', 'sem_pedido', 'manual'].includes(tipo);

    if (!finalizado) {
      if (!analise.dataset.rlnPrimeiroVistoEm) {
        analise.dataset.rlnPrimeiroVistoEm = String(Date.now());
      }
      const inicio = Number(analise.dataset.iniciadoEm || analise.dataset.rlnPrimeiroVistoEm || 0);
      const protocoloV2 = analise.dataset.bsaProtocoloPedidos === '2';
      const agora = Date.now();
      const ultimoProgresso = Math.max(inicio || 0, Number(analise.dataset.ultimoProgressoEm || 0));
      const excedeu = protocoloV2
        ? (inicio && agora - inicio >= TEMPO_MAXIMO_ANALISE_PEDIDOS_V2) ||
          (ultimoProgresso && agora - ultimoProgresso >= TEMPO_MAXIMO_SEM_PROGRESSO_PEDIDOS_V2)
        : inicio && agora - inicio >= TEMPO_MAXIMO_ANALISE_PEDIDOS;
      if (excedeu) {
        pausarFalhaTecnicaPedidos(`A análise de pedidos excedeu ${protocoloV2 ? '90s sem progresso ou 5min no total' : '60s'}: ${mensagem || 'sem progresso informado'}.`);
        return;
      }

      const estado = lerEstado();
      const mensagemEspera = mensagem
        ? `Extensão verificando os pedidos: ${mensagem}`
        : 'Extensão verificando os pedidos. Aguardando o resultado final.';
      if (estado.etapa !== 'analisando_pedidos_extensao' || estado.mensagem !== mensagemEspera) {
        salvarEstado({
          ...estado,
          etapa: 'analisando_pedidos_extensao',
          mensagem: mensagemEspera,
          acaoAtual: '',
          acaoSolicitadaEm: 0,
        });
      }
      return;
    }

    const quantidadeConfirmada = Number(analise.dataset.quantidadeSelecionados || selecionados.length);
    const valoresConfirmados = normalizarTexto(analise.dataset.pedidosSelecionados || '');
    const valoresSelecionados = selecionados.map((campo) => campo.value).join(',');
    const assinatura = [
      tipo,
      analise.dataset.finalizado || 'legado',
      mensagem,
      quantidadeConfirmada,
      valoresConfirmados,
      valoresSelecionados,
      analise.dataset.bsaProvaSemPedido || '',
      analise.dataset.bsaPesquisaIncompleta || '',
      botao?.disabled,
    ].join('|');
    if (!ficouEstavel('resultado_final_analise_pedidos', assinatura, 1000)) return;

    if (tipo === 'manual') {
      // O resultado "manual" pode significar APENAS que havia um pedido
      // disponível. Nesse caso, o marcador informa 1 selecionado, mas o
      // checkbox real pode continuar desmarcado. Verificar, marcar e vincular.
      // CRF 0.5.35: única opção elegível, identificada pela extensão 1.0.18.
      // Tenta o vínculo nativo; não registra cobertura comercial presumida.
      if (checkboxes.length === 1 && analise.dataset.crfPedidoUnico === String(checkboxes[0].value) &&
          analise.dataset.crfPedidoUnico && !checkboxes[0].disabled && elementoVisivel(checkboxes[0]) &&
          checkboxes[0].dataset.bsaIgnorado !== '1') {
        if (vincularPedidoUnicoComMarcadorManual(analise, checkboxes, botao)) return;
      }

      // Uma escolha manual efetivamente marcada é válida para TENTAR o
      // vínculo nativo; não presumimos compatibilidade comercial.
      const chaveManual = `${notaSelecao.nfKey}:pedidos:vincular`;
      if (lerEstado().acaoAtual === chaveManual) {
        solicitarAcao(chaveManual, 'selecao_pedidos', 'Vínculo manual solicitado; aguardando confirmação nativa.', botao);
        return;
      }
      const radiosManuais = Array.from(document.querySelectorAll('#formPedidos input[type="radio"][name="localEntregaKey"]'));
      const erroManual = validarMarcacaoManualCRF(analise, selecionados, radiosManuais);
      if (erroManual) {
        pausarAutomacao(`${erroManual} Confira os pedidos e, se necessário, clique em Vincular pedido(s) no ERP; depois use Retomar.`, 'selecao_manual_pedidos');
        return;
      }
      if (!botaoPronto(botao)) return;
      const assinaturaManual = [nfEsperada, valoresSelecionados, ...radiosManuais.map(r=>`${r.value}:${r.checked}:${r.disabled}`)].join('|');
      if (!ficouEstavel('selecao_manual_pronta', assinaturaManual, 850)) return;
      // Nunca reaproveitar prova automática anterior como prova desta seleção.
      if (crfExecAtual()?.selecao) crfAtualizar(r=>({...r,selecao:null}));
      solicitarAcao(chaveManual, 'selecao_pedidos',
        `Seleção manual conferida (${selecionados.length} pedido(s)): ${selecionados.map(c=>c.value.split('|')[0]).join(', ')}. Vinculando para validação nativa.`, botao);
      return;
    }

    if (tipo === 'sem_pedido') {
      let prova = null;
      try { prova = JSON.parse(analise.dataset.bsaProvaSemPedido || 'null'); } catch {}
      const negativaComprovada = analise.dataset.bsaProtocoloPedidos === '2' &&
        prova?.nfKey === nfEsperada && prova.completa === true &&
        Number.isSafeInteger(prova.total) && prova.total > 0 && prova.total <= checkboxes.length &&
        prova.concluidos === prova.total && prova.falhas === 0 && prova.incertos === 0 &&
        prova.cancelados === 0 && prova.naoIniciados === 0 && prova.correspondencias === 0 &&
        quantidadeConfirmada === 0 && !selecionados.length && !carregamentoVisivel();
      if (!negativaComprovada) {
        pausarFalhaTecnicaPedidos('Resultado sem pedido sem prova integral ou com tela inconsistente.');
        return;
      }
      if(prova.tipoNF==='2'&&prova.tipoIncompativel===true){
        const dados=lerCadastroPreDoCompradores(nfEsperada,notaSelecao.comprador);
        crfAcumular('sem_pedido_bonificacao','NF sem pedido de bonificação',dados?.codigos?.map(produtoKey=>({produtoKey}))||[]);
        abortarAutomaticamente('NF sem pedido de bonificação');return;
      }
      const dados=lerCadastroPreDoCompradores(nfEsperada,notaSelecao.comprador);
      if(dados&&Array.isArray(prova.diagnosticos)&&prova.diagnosticos.length===prova.total){
        for(const k of new Set(dados.codigos)){
          const encontrados=prova.diagnosticos.flatMap(d=>(d.produtosNf||[]).filter(i=>i.produtoKey===k));
          const saldos=encontrados.flatMap(i=>i.saldosExatos||[]);
          const tipo=saldos.some(x=>x.pedido>0)&&saldos.every(x=>x.saldo<=0)?'sem_saldo':'sem_pedido';
          crfAcumular(tipo,TIPOS_DIVERGENCIA[tipo],[{produtoKey:k}]);
        }
        abortarAutomaticamente(crfMotivo(crfExecAtual()));return;
      }
      registrarDivergenciaNota('sem_pedido');
      abortarAutomaticamente(`Sem pedido compatível: ${prova.concluidos}/${prova.total} pedidos elegíveis consultados sem falhas e sem correspondência com saldo positivo.`);
      return;
    }

    if (tipo !== 'ok' || !selecionados.length) {
      // O marcador v21 não distingue falha de busca HTTP de ausência de saldo.
      // Mesmo a mensagem negativa da extensão não é prova de pesquisa completa.
      pausarFalhaTecnicaPedidos(`Resultado da extensão não comprova a seleção: ${mensagem || 'sem resultado informado'}.`);
      return;
    }

    if (quantidadeConfirmada !== selecionados.length
      || (valoresConfirmados && valoresConfirmados !== valoresSelecionados)) {
      pausarFalhaTecnicaPedidos('A extensão informou que terminou, mas a marcação visível dos pedidos ainda não corresponde ao resultado final.');
      return;
    }

    const nota = notaAtual();
    if (!nota || !botaoPronto(botao)) return;
    let selecao;try{selecao=JSON.parse(analise.dataset.crfSelecao||'null');}catch(_){}
    if(selecao?.nfKey===nfEsperada&&Array.isArray(selecao.provas)&&Array.isArray(selecao.pedidos)&&selecao.pedidos.join(',')===valoresSelecionados&&Number(selecao.em)>=crfExecAtual()?.inicio)crfAtualizar(r=>({...r,selecao}));
    if (analise.dataset.bsaPesquisaIncompleta === '1') {
      const estado = lerEstado();
      const chave = `${nota.nfKey}:pesquisa_pedidos_incompleta`;
      if (!estado.tentativas[chave]) {
        salvarEstado({ ...estado, tentativas: { ...estado.tentativas, [chave]: 1 } });
        registrar('Pesquisa incompleta, mas cobertura positiva comprovada. Vinculando sem garantia da melhor ordem.', 'aviso');
      }
    }
    solicitarAcao(
      `${nota.nfKey}:pedidos:vincular`,
      'selecao_pedidos',
      `${mensagem} Clicando em Vincular pedido(s).`,
      botao,
    );
  }

  // CRF 0.5.37: retorno nativo vazio também pode ser resultado de busca.
  // A ausência inicial de vínculo não prova ausência de pedidos. Uma página
  // inalterada após um clique tampouco prova que a busca foi executada.
  let crfFormOrigemBuscaOutros = null;
  // CRF 0.5.46: toast transitório da busca nativa. Nunca usar texto solto
  // da página nem reaproveitar aviso visível antes do clique.
  const CRF_AVISOS_BUSCA_OUTROS = '.toast-message, .toast, .toast-body, #toast-container > div, .noty_body, .noty_text, .noty_bar, .ui-pnotify-text, .ui-pnotify, .gritter-item, .jGrowl-notification, .notification, .notification-message, .notificacao, [data-notify="message"], [role="alert"], [role="status"], .alert, .errorBox li, .ui-state-error';
  let crfCapturaBuscaOutros = null;
  function crfAvisoNegativoBuscaOutros(texto) {
    const t = normalizarComparacao(texto).replace(/^(?:atencao|aviso|informacao|erro)\s*[:!.-]?\s+/, '').replace(/^[×✕✖]\s*|\s*[×✕✖]$/g, '').trim();
    return /^(?:nenhum pedido (?:foi encontrado|encontrado|disponivel)|nenhum pedido|nao (?:ha|existem?|tem) pedidos?(?: disponiveis?)?|nao (?:foi encontrado nenhum pedido|foram encontrados pedidos|foram encontrados nenhum pedido|foram encontrados pedidos disponiveis))(?: para (?:esta|a) (?:nota fiscal|nf))?[.!]?$/.test(t);
  }
  function crfAvisosVisiveisBuscaOutros() {
    const mapa = new Map();
    for (const el of document.querySelectorAll(CRF_AVISOS_BUSCA_OUTROS)) {
      if (painel && painel.contains(el)) continue;
      if (!elementoVisivel(el)) continue;
      const t = normalizarTexto(el.textContent);
      if (crfAvisoNegativoBuscaOutros(t)) mapa.set(el,t);
    }
    return mapa;
  }
  function crfEncerrarCapturaBuscaOutros(c = crfCapturaBuscaOutros) {
    if (!c) return;
    c.observador?.disconnect();
    if (crfCapturaBuscaOutros === c) crfCapturaBuscaOutros = null;
  }
  function crfContextoCapturaBuscaOutros(c, estado) {
    return !!c && estado.executando && !estado.pausado &&
      somenteNumeros(notaAtual(estado)?.nfKey) === c.origem.nf &&
      crfExecAtual(estado)?.id === c.origem.execucao &&
      estado.acaoAtual === `${c.origem.nf}:pedidos:buscar_outros` &&
      estado.acaoDocumentoId === c.origem.documento &&
      Number(estado.acaoSolicitadaEm || 0) >= c.origem.em &&
      Date.now() - Number(estado.acaoSolicitadaEm || 0) <= TEMPO_MAXIMO_CORRECAO_PEDIDOS;
  }
  function crfCapturarAvisoBuscaOutros(c = crfCapturaBuscaOutros) {
    if (!c || c.aviso) return;
    const estado = lerEstado();
    if (!crfContextoCapturaBuscaOutros(c,estado)) { crfEncerrarCapturaBuscaOutros(c); return; }
    const form = document.querySelector('#formExibePedidos');
    if (!form || nfKeyDaPagina() !== c.origem.nf ||
      somenteNumeros(form.querySelector('input[name="nfKey"], input[name="notaFiscalKey"]')?.value) !== c.origem.nf ||
      form.querySelector('input[name="conversationId"]')?.value !== c.origem.cid) return;
    const novos = crfAvisosVisiveisBuscaOutros();
    for (const [el,t] of novos) {
      if (c.anteriores.get(el) !== t) { c.aviso = {texto:t,em:Date.now()}; break; }
    }
    c.anteriores = novos;
    if (c.aviso) c.observador?.disconnect(); // guardar prova mesmo depois que o toast desaparecer
  }
  function crfIniciarCapturaBuscaOutros(origem) {
    crfEncerrarCapturaBuscaOutros();
    const c = {origem,anteriores:crfAvisosVisiveisBuscaOutros(),aviso:null,observador:null};
    crfCapturaBuscaOutros = c;
    c.observador = new MutationObserver(() => crfCapturarAvisoBuscaOutros(c));
    c.observador.observe(document.documentElement,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden','aria-hidden','role']});
    window.setTimeout(() => crfEncerrarCapturaBuscaOutros(c),TEMPO_MAXIMO_CORRECAO_PEDIDOS+5000);
    return c;
  }
  function crfAvisoConfirmadoBuscaOutros(origem, estado) {
    const c = crfCapturaBuscaOutros;
    if (!c || !origem || c.origem.em !== origem.em || c.origem.cid !== origem.cid ||
      c.origem.nf !== origem.nf || c.origem.execucao !== origem.execucao ||
      c.origem.documento !== origem.documento || !crfContextoCapturaBuscaOutros(c,estado)) return '';
    crfCapturarAvisoBuscaOutros(c);
    return c.aviso?.texto || '';
  }
  function crfBuscaOutrosExpirou(estado, agora = Date.now()) {
    return /:pedidos:buscar_outros$/.test(estado.acaoAtual || '') &&
      Number(estado.acaoSolicitadaEm || 0) > 0 && agora - Number(estado.acaoSolicitadaEm) >= TEMPO_MAXIMO_CORRECAO_PEDIDOS;
  }

  function crfRetornoVazioBuscaOutros(origem, atual) {
    if (!origem || origem.nf !== atual.nf || !origem.cid || origem.cid !== atual.cid ||
        !origem.execucao || origem.execucao !== atual.execucao || !atual.estruturaVazia ||
        !atual.acaoConfirmada || !Number.isFinite(origem.em) || origem.em <= 0) return false;
    // Navegação nativa posterior à ação, nunca recarga manual, back/forward
    // ou simples reinjeção do userscript no mesmo documento.
    if (atual.documento !== origem.documento) {
      return atual.tipoNavegacao === 'navigate' && Number.isFinite(atual.origemTempo) &&
        atual.origemTempo >= origem.em && atual.origemTempo > origem.origemTempo &&
        (atual.http === 0 || (atual.http >= 200 && atual.http < 300));
    }
    // Suporte à eventual atualização AJAX: exigir substituição do formulário
    // original pelo ERP, não mera espera com a mesma página.
    return atual.formularioSubstituido === true;
  }

  function tratarPedidosSemPedido() {
    if (tratarDesvinculacaoCorretivaDePedidos()) return;
    const estado = lerEstado();
    const form = document.querySelector('#formExibePedidos');
    if (!form || document.readyState !== 'complete' || carregamentoVisivel()) return;
    const nf = somenteNumeros(notaAtual(estado)?.nfKey);
    const nfForm = somenteNumeros(form.querySelector('input[name="nfKey"], input[name="notaFiscalKey"]')?.value);
    const cid = form.querySelector('input[name="conversationId"]')?.value || '';
    const execucao = crfExecAtual(estado)?.id || '';
    if (!nf || nfForm !== nf || nfKeyDaPagina() !== nf || !cid || !execucao) {
      pausarFalhaTecnicaPedidos('Identidade não comprovada na tela de pedidos vazia.');
      return;
    }
    if (document.querySelector('#dadosPedidos tbody tr, #formPedidos, input[name="pedidoKeys"], #btnVincular, #btnProsseguirParaEditarItens, #formExibeItensNaoPedidos, [onclick*="desvincularPedido"]')) return;
    const botao = Array.from(document.querySelectorAll('button')).find(b => String(b.getAttribute('onclick') || '').includes('vincularOutrosPedidos'));
    const titulo = normalizarComparacao(document.querySelector('.page-subtitle')?.textContent);
    const erro = normalizarComparacao(mensagemErroVisivel());
    const negativa = /^nenhum pedido foi encontrado[.!]?$/.test(erro);
    const fatal = erroFatalDaPagina();
    const estruturaVazia = titulo === 'pedidos vinculados' && !!botao && elementoVisivel(botao) &&
      !!document.querySelector('#btnCriarPedidoBaseadoNf') && !form.querySelector('#pedidoAtualKey')?.value;
    const chave = `${nf}:buscar_pedidos_sem_vinculo`;
    const acao = `${nf}:pedidos:buscar_outros`;
    const tentativas = estado.tentativas || {};
    const origem = tentativas[`${chave}:origem`];
    const nav = performance.getEntriesByType('navigation')[0];
    const atual = {nf,cid,execucao,documento:ABA_ID,origemTempo:performance.timeOrigin,
      tipoNavegacao:nav?.type || '',http:Number(nav?.responseStatus || 0),estruturaVazia,
      acaoConfirmada:estado.acaoAtual === acao && estado.acaoDocumentoId === origem?.documento &&
        Number(estado.acaoSolicitadaEm || 0) >= Number(origem?.em || 0),
      formularioSubstituido:!!crfFormOrigemBuscaOutros && crfFormOrigemBuscaOutros !== form && !crfFormOrigemBuscaOutros.isConnected};
    const retornoVazio = crfRetornoVazioBuscaOutros(origem, atual);
    const estruturaAviso = titulo === 'pedidos vinculados' && !!botao && elementoVisivel(botao) && !form.querySelector('#pedidoAtualKey')?.value;
    const avisoCapturado = estruturaAviso && atual.acaoConfirmada ? crfAvisoConfirmadoBuscaOutros(origem,estado) : '';
    if (!ficouEstavel(`pedidos_sem_vinculo:${nf}`, `${nf}|${cid}|${titulo}|${erro}|${fatal}|${!!botao}|${botao?.disabled}|${estado.acaoAtual}|${retornoVazio}|${avisoCapturado}`, 1800)) return;
    if (fatal || (erro && !negativa && !crfAvisoNegativoBuscaOutros(erro))) { pausarFalhaTecnicaPedidos(`Erro ao consultar pedidos: ${fatal || erro}`); return; }
    if (negativa || avisoCapturado || retornoVazio) {
      crfEncerrarCapturaBuscaOutros();
      registrar(avisoCapturado ? `Busca nativa confirmou ausência de pedidos: ${avisoCapturado}` : negativa ? 'Bluesoft informou que nenhum pedido foi encontrado.' :
        'Busca nativa concluída: a Bluesoft retornou Pedidos vinculados sem grade, vínculo ou opção de Prosseguir.', 'info');
      registrarDivergenciaNota('sem_pedido');
      const motivo = 'Sem pedido: Nenhum pedido foi encontrado pela Bluesoft após buscar pedidos disponíveis.';
      // Manter o registro das divergências anteriores se a nota for abortada.
      // Em pausa manual, a pendência pode ser resolvida pelo operador.
      if (lerAjustes().autoAbortar && crfExecAtual()?.bloqueios.length) crfAcumular('sem_pedido', motivo);
      abortarAutomaticamente(motivo);
      return;
    }
    if (tentativas[chave]) {
      if (estado.acaoAtual === acao && Date.now() - Number(estado.acaoSolicitadaEm || 0) < TEMPO_MAXIMO_CORRECAO_PEDIDOS) return;
      pausarAutomacao(`Busca inconclusiva: não houve retorno nativo vazio confirmado (nova página: ${origem ? atual.documento !== origem.documento : 'sem origem'}; navegação: ${atual.tipoNavegacao || '?'}; formulário substituído: ${atual.formularioSubstituido}). Nenhum pedido foi descartado.`, 'pedido_busca_inconclusiva');
      return;
    }
    if (!botaoPronto(botao)) {
      pausarAutomacao('Não há botão de busca de pedidos disponível nesta tela vazia. Não é prova de ausência de pedido.', 'pedido_busca_inconclusiva');
      return;
    }
    const origemNova = {nf,cid,execucao,documento:ABA_ID,origemTempo:performance.timeOrigin,em:Date.now()};
    crfFormOrigemBuscaOutros = form;
    salvarEstado({...estado, tentativas:{...tentativas,[chave]:1,[`${chave}:origem`]:origemNova}});
    const captura = crfIniciarCapturaBuscaOutros(origemNova);
    if (solicitarAcao(acao,'selecao_pedidos','Nenhum vínculo atual; consultando pedidos pelo botão Vincular outros pedidos (uma tentativa).',botao)) {
      crfCapturarAvisoBuscaOutros(captura);
    } else crfEncerrarCapturaBuscaOutros(captura);
  }

  // CORRECAO_UNICA_PEDIDOS: entrada direta em Pedidos vinculados.
  function iniciarCorrecaoDiretaPedidosVinculados() {
    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota || passouPelaSelecaoPedidos(nota, estado)) return false;
    const chaveTentativa = chaveTentativaCorrecaoPedidos(nota.nfKey);
    if (recuperacaoPedidosDaNota(nota, estado) || Number(estado.tentativas[chaveTentativa] || 0) >= 1) {
      registrarFalhaCorrecaoPedidos('A correção única já foi utilizada; não repetirei a desvinculação.');
      return true;
    }
    const form = document.querySelector('#formExibePedidos');
    const nfKey = somenteNumeros(nota.nfKey);
    const nfForm = somenteNumeros(form?.querySelector('input[name="nfKey"]')?.value);
    const linhas = Array.from(document.querySelectorAll('#dadosPedidos tbody tr'))
      .filter((linha) => linha.querySelector('td'));
    const botoes = botoesDesvincularPedido();
    const ids = botoes.map((item) => item.id);
    if (carregamentoVisivel() || !linhas.length) return true;
    const assinatura = `${nfKey}|${nfForm}|${linhas.length}|${ids.join(',')}`;
    if (!ficouEstavel('correcao_direta_pedidos', assinatura, 1200)) return true;
    if (!nfKey || nfForm !== nfKey || nfKeyDaPagina() !== nfKey
      || botoes.length !== linhas.length || ids.some((id) => !id)
      || new Set(ids).size !== ids.length
      || linhas.some((linha) => botoes.filter((item) => linha.contains(item.elemento)).length !== 1)) {
      pausarAutomacao('Não foi possível comprovar a NF e todos os X dos pedidos pré-vinculados. Nenhum pedido foi removido.',
        'correcao_direta_pedidos_insegura');
      return true;
    }
    if (!botoes.every((item) => botaoPronto(item.elemento))) return true;
    salvarEstado({
      ...estado,
      tentativas: { ...estado.tentativas, [chaveTentativa]: 1 },
      recuperacaoPedidos: {
        nfKey, fase: 'desvinculando', pedidosOriginais: ids,
        pedidosRemocaoSolicitada: [], pedidoPendente: '', iniciadaEm: Date.now(),
      },
    });
    registrar(`Pedido(s) ${ids.join(',')} já vinculado(s) antes da seleção; iniciando correção única pelo X.`, 'info');
    return tratarDesvinculacaoCorretivaDePedidos();
  }

  function tratarPedidosVinculados() {
    if (tratarDesvinculacaoCorretivaDePedidos()) return;
    if (iniciarCorrecaoDiretaPedidosVinculados()) return;
    const erro = mensagemErroVisivel();
    const problemaVinculo = textoDeProblemaDeVinculo();
    if (problemaVinculo) {
      registrarDivergenciaNota('sem_pedido');
      abortarAutomaticamente(`Ainda existem itens sem vínculo com pedido: ${problemaVinculo}`);
      return;
    }
    if (erro) {
      falharEFechar('pedidos_vinculados_prosseguir', erro);
      return;
    }

    const linhas = Array.from(document.querySelectorAll('#dadosPedidos tbody tr'));
    const botao = document.querySelector('#btnProsseguirParaEditarItens');
    const assinatura = `${linhas.length}|${normalizarTexto(document.querySelector('.page-subtitle')?.textContent)}|${botao?.disabled}`;
    if (!linhas.length || !ficouEstavel('pedidos_vinculados', assinatura, 1200)) return;

    const nota = notaAtual();
    solicitarAcao(
      `${nota.nfKey}:pedidos_vinculados:prosseguir`,
      'pedidos_vinculados_prosseguir',
      'Pedido(s) vinculado(s) e nenhum item sem vínculo detectado; clicando em Prosseguir.',
      botao,
    );
  }

  function tratarItensImpostos() {
    const problemaVinculo = textoDeProblemaDeVinculo();
    if (problemaVinculo) {
      registrarDivergenciaNota('sem_pedido');
      abortarAutomaticamente(`Foi encontrado item sem pedido na conferência: ${problemaVinculo}`);
      return;
    }
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('itens_impostos_prosseguir', erro);
      return;
    }

    const seletorItens = document.querySelector('#notaFiscalItemKeyProximo');
    const botao = document.querySelector('#btnProsseguirDoItemPedido');
    const assinatura = `${seletorItens?.options?.length || 0}|${seletorItens?.value || ''}|${botao?.disabled}`;
    if (!seletorItens?.options?.length || !ficouEstavel('itens_impostos', assinatura, 1200)) return;

    const nota = notaAtual();
    solicitarAcao(
      `${nota.nfKey}:itens_impostos:prosseguir`,
      'itens_impostos_prosseguir',
      `Tela de impostos reconhecida com ${seletorItens.options.length} item(ns); clicando em Prosseguir.`,
      botao,
    );
  }

  function botaoProsseguirItensBloqueados() {
    return Array.from(document.querySelectorAll('button'))
      .find((botao) => String(botao.getAttribute('onclick') || '').includes('prosseguirParaTotalizacao'))
      || null;
  }

  function resumoItensBloqueados() {
    const linhas = Array.from(document.querySelectorAll('#tabelaItensBloquedos tbody tr'));
    const exemplos = linhas.slice(0, 2).map((linha) => {
      const celulas = Array.from(linha.cells || []);
      const descricao = normalizarTexto(celulas[1]?.textContent || '');
      const percentual = normalizarTexto(celulas[5]?.textContent || '');
      const limite = normalizarTexto(celulas[6]?.textContent || '');
      return `${descricao}${percentual ? ` (${percentual}; limite ${limite || '?'})` : ''}`;
    }).filter(Boolean);
    return {
      quantidade: linhas.length,
      exemplos,
    };
  }

  let crfCustoEmCurso=null;
  function crfLerBloqueiosCusto() {
    const tabela=document.querySelector('#formItensBloqueados #tabelaItensBloquedos');
    const h=[...tabela?.querySelectorAll('thead th')||[]].map(e=>normalizarComparacao(e.textContent));
    if(JSON.stringify(h)!==JSON.stringify(['codigo','descricao','custo unitario','preco atual','diferenca','percentual de diferenca','percentual maximo permitido']))return [];
    const linhas=[...tabela.querySelectorAll('tbody tr')];
    if(!linhas.length||linhas.some(l=>l.cells.length!==7))return [];
    return linhas.map(l=>({produtoKey:normalizarTexto(l.cells[0].textContent),descricao:normalizarTexto(l.cells[1].textContent),custo:normalizarTexto(l.cells[2].textContent),preco:normalizarTexto(l.cells[3].textContent),diferenca:normalizarTexto(l.cells[4].textContent),percentual:normalizarTexto(l.cells[5].textContent),limite:normalizarTexto(l.cells[6].textContent)}));
  }
  function crfAssinaturaCusto(itens) {return JSON.stringify(itens.map(({atribuicaoCusto,...i})=>i));}
  function crfCatalogoCusto() {
    const c=JSON.parse(localStorage.getItem('crf:compradores:setores:v1')||'null');
    if(c?.v!==1||!Number.isFinite(c.coletadoEm)||Date.now()<c.coletadoEm||Date.now()-c.coletadoEm>=3600000||!Array.isArray(c.linhas))throw new Error('Catálogo de setores indisponível ou vencido');
    return c;
  }
  function crfCandidatoCusto(i,linhas) {
    // Nome exato apenas delimita a consulta; não autoriza atribuição sozinho.
    const candidatos=linhas.filter(x=>normalizarComparacao(x.descricao)===normalizarComparacao(i.descricao));
    if(candidatos.length!==1||!codigoCadastroPreValido(candidatos[0].produtoNf))throw new Error('Produto/linha faturada não identificada de forma única');
    const x=candidatos[0];
    if(linhas.filter(y=>y.produtoNf===x.produtoNf).length!==1)throw new Error('Mais de uma linha faturada do mesmo produto');
    return x;
  }
  function crfCadastroCusto(doc,codigo) {
    const principais=[...doc.querySelectorAll('input[id="produtoKey"]')];
    const principal=principais.length===1?String(principais[0].value).trim():'';
    if(!codigoCadastroPreValido(principal)||!codigoCadastroPreValido(codigo))throw new Error('Identidade do produto principal não confirmada');
    const caixas=[];
    if(principal!==codigo){
      const id='produtoCaixa_produtoCaixaKey_'+codigo;
      // Valida apenas a caixa faturada; linhas de outras caixas e modelos vazios não são prova contra ela.
      const alvo=[...doc.querySelectorAll('#tableCompraCaixa input[name="produtoCaixa.produtoCaixaKey"]')].filter(e=>e.id===id||String(e.value).trim()===codigo);
      if(alvo.length!==1||alvo[0].id!==id||String(alvo[0].value).trim()!==codigo||!alvo[0].closest('tr'))throw new Error('Identidade da caixa faturada não confirmada: '+codigo);
      caixas.push(codigo);
    }
    const selects=doc.querySelectorAll('#compras_setorCompra');
    const opcoes=selects.length===1?[...selects[0].querySelectorAll('option[selected]')]:[];
    const setorKey=opcoes.length===1?String(opcoes[0].value).trim():'';
    if(!codigoCadastroPreValido(setorKey))throw new Error('Setor do produto não confirmado');
    return {principal,caixas,setorKey,codigo};
  }
  function crfAtribuirCusto(i,linhas,cadastro,catalogo,nota) {
    if(String(i.produtoKey)!==cadastro.principal&&String(i.produtoKey)!==cadastro.codigo)throw new Error('Código bloqueado não corresponde ao principal ou à caixa faturada');
    const ids=new Set(cadastro.codigo!==cadastro.principal?[cadastro.codigo]:[cadastro.principal,...cadastro.caixas]);
    const rel=linhas.filter(x=>ids.has(x.produtoNf));
    // Descrição exata da tela nativa: nunca associar por aproximação de nome.
    const candidatos=rel.filter(x=>normalizarComparacao(x.descricao)===normalizarComparacao(i.descricao));
    if(candidatos.length!==1)throw new Error('Produto/linha faturada não identificada de forma única');
    const x=candidatos[0];
    if(linhas.filter(y=>y.produtoNf===x.produtoNf).length!==1)throw new Error('Mais de uma linha faturada do mesmo produto');
    const setores=catalogo.linhas.filter(s=>String(s.setorKey)===cadastro.setorKey);
    if(setores.length!==1||setores[0].ativo!==true||!normalizarTexto(setores[0].comprador))throw new Error('Comprador do setor não confirmado');
    const comprador=normalizarTexto(setores[0].comprador);
    if(!nomesEmComprador(nota.comprador).some(n=>normalizarComparacao(n)===normalizarComparacao(comprador)))throw new Error('Comprador atual não consta na NF da fila');
    return {ok:true,nfKey:String(nota.nfKey),total:linhas.length,indice:x.indice,produtoNf:x.produtoNf,produtoPrincipal:cadastro.principal,setorKey:cadastro.setorKey,comprador};
  }
  async function crfConsultarBloqueiosCusto(nota,itens,totalEsperado) {
    const falha=(i,erro)=>({...i,atribuicaoCusto:{ok:false,motivo:String(erro?.message||erro)}});
    const ctrl=new AbortController(), timer=setTimeout(()=>ctrl.abort(),12000);
    const get=async(url,accept)=>{
      const res=await fetch(url,{method:'GET',credentials:'same-origin',cache:'no-store',signal:ctrl.signal,headers:{Accept:accept}});
      if(!res.ok)throw new Error('HTTP '+res.status);return res;
    };
    try {
      const nfKey=String(nota.nfKey), catalogo=crfCatalogoCusto();
      const j=await (await get(`/flex//erp-app/areas/operacao/recebimento/confronto-nfe-x-pedido/${encodeURIComponent(nfKey)}.action`,'application/json')).json();
      const v=interpretarConfrontoCadastroPre(j,nfKey);
      if(totalEsperado!=null&&v.total!==totalEsperado)throw new Error('Total faturado mudou desde a abertura da NF');
      const linhas=j.itens.map((x,k)=>({indice:k+1,produtoNf:codigoCadastroPreValido(x.produtoKey)?String(x.produtoKey):null,descricao:normalizarTexto(x.produto||x.produtoDescricao||'')}));
      const cache=new Map(), saida=[];
      // Uma consulta por produto faturado candidato, confirmando o vínculo ao código bloqueado.
      for(const i of itens){
        try {
          const candidato=crfCandidatoCusto(i,linhas), codigo=candidato.produtoNf;
          if(!cache.has(codigo))cache.set(codigo,(async()=>crfCadastroCusto(new DOMParser().parseFromString(await (await get(`/flex/comercial/produto/editar.action?produtoKey=${encodeURIComponent(codigo)}`,'text/html,application/xhtml+xml')).text(),'text/html'),codigo))());
          const cadastro=await cache.get(codigo);
          // Reconfirma catálogo antes de publicar a atribuição.
          const atual=crfCatalogoCusto();
          if(atual.coletadoEm!==catalogo.coletadoEm)throw new Error('Catálogo de setores mudou durante a consulta');
          saida.push({...i,atribuicaoCusto:crfAtribuirCusto(i,linhas,cadastro,atual,nota)});
        }catch(e){saida.push(falha(i,e));}
      }
      return saida;
    }catch(e){return itens.map(i=>falha(i,e));}finally{clearTimeout(timer);}
  }
  function tratarItensBloqueadosCustoPreco() {
    const botao=botaoProsseguirItensBloqueados(), form=document.querySelector('#formItensBloqueados');
    const resumo=resumoItensBloqueados();
    if(!botao||!form||!resumo.quantidade||carregamentoVisivel())return;
    const itens=crfLerBloqueiosCusto();
    if(!itens.length||itens.some(i=>!codigoCadastroPreValido(i.produtoKey)||!i.descricao)){pausarAutomacao('CRF: tabela de custo não interpretada; não avançar.', 'falha_tecnica_custo');return;}
    const assinatura=crfAssinaturaCusto(itens), nota=notaAtual(), r=crfExecAtual();
    if(!r||!nota||!ficouEstavel('itens_bloqueados_custo_preco',assinatura+'|'+botao.disabled,1200))return;
    const motivo=`Bloqueio custo/preço (${itens.length} item(ns))`;
    let b=r.bloqueios.find(b=>b.tipo==='custo_preco'&&crfAssinaturaCusto(b.itens||[])===assinatura);
    // O impedimento é registrado ANTES de qualquer consulta. Falha de atribuição nunca libera a NF.
    if(!b){crfAcumular('custo_preco',motivo,itens.map(i=>({...i,atribuicaoCusto:null})));return;}
    if(!b.itens.every(i=>i.atribuicaoCusto&&typeof i.atribuicaoCusto.ok==='boolean')){
      if(crfCustoEmCurso)return;
      const trabalho={id:r.id,form,assinatura};crfCustoEmCurso=trabalho;
      crfConsultarBloqueiosCusto(nota,itens,r.totalFaturados).then(saida=>{
        const e=lerEstado(), atual=crfExecAtual(e);
        if(!e.executando||e.pausado||atual?.id!==trabalho.id||document.querySelector('#formItensBloqueados')!==form||crfAssinaturaCusto(crfLerBloqueiosCusto())!==assinatura||!conferirIdentidadeDaNota())return;
        crfAtualizar(x=>({...x,autorizacao:null,bloqueios:x.bloqueios.map(b=>b.tipo==='custo_preco'&&crfAssinaturaCusto(b.itens||[])===assinatura?{...b,itens:saida}:b)}));
      }).catch(e=>console.warn('[CRF] atribuição custo:',e)).finally(()=>{if(crfCustoEmCurso===trabalho)crfCustoEmCurso=null;});
      return;
    }
    solicitarAcao(`${nota.nfKey}:custo_preco:prosseguir`,'custo_preco_prosseguir','Bloqueio de custo registrado; prosseguindo SOMENTE para análise, liberação impedida.',botao);
  }

  function tratarTotalizacao() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('totalizacao_prosseguir', erro);
      return;
    }

    const tabela = document.querySelector('#tabelaTotalizacao');
    const botao = document.querySelector('#botaoProsseguir');
    if (!tabela || !botao || carregamentoVisivel()) return;
    const diferencas = Array.from(tabela.querySelectorAll('td.diferenca'));
    const linhas = Array.from(tabela.querySelectorAll('tbody tr'));
    const itensNaoPedidos = linhas
      .map((linha) => linha.cells?.[4])
      .filter(Boolean);
    const assinatura = [
      ...diferencas.map((celula) => normalizarTexto(celula.textContent)),
      '|NAO_PEDIDOS|',
      ...itensNaoPedidos.map((celula) => normalizarTexto(celula.textContent)),
      botao.disabled,
    ].join('¦');
    if (!diferencas.length || !itensNaoPedidos.length || !ficouEstavel('totalizacao', assinatura, 1200)) return;

    const valoresDiferenca = diferencas.map((celula) => valorMonetarioBr(celula.textContent));
    const valoresNaoPedidos = itensNaoPedidos.map((celula) => valorMonetarioBr(celula.textContent));
    if ([...valoresDiferenca, ...valoresNaoPedidos].some(Number.isNaN)) {
      pausarAutomacao('Não consegui interpretar todos os valores da totalização.', 'falha_tecnica_totalizacao');
      return;
    }
    const diferencasNaoZero = valoresDiferenca.filter((valor) => Math.abs(valor) > 0.004);
    const naoPedidosNaoZero = valoresNaoPedidos.filter((valor) => Math.abs(valor) > 0.004);
    if (diferencasNaoZero.length) crfAcumular('valor',`Totalização divergente: ${diferencasNaoZero.length} campo(s) não zerado(s)`);
    if (naoPedidosNaoZero.length) crfAcumular('sem_pedido',`Totalização: ${naoPedidosNaoZero.length} campo(s) de itens não pedidos`);
    crfAtualizar(r=>({...r,totalizacaoOk:true}));

    const nota = notaAtual();
    solicitarAcao(
      `${nota.nfKey}:totalizacao:prosseguir`,
      'totalizacao_prosseguir',
      diferencasNaoZero.length||naoPedidosNaoZero.length?'Totalização com impeditivos registrados; avançando para análise.':'Totalização conferida: diferenças e itens não pedidos zerados; clicando em Prosseguir.',
      botao,
    );
  }

  // =====================================================
  // REGRA VENCIMENTO DIVERGENCIA FINANCEIRA
  // XML tem prioridade. ERP só é escolhido quando o XML não estiver disponível
  // como opção e as datas das duas origens forem seguras e compatíveis.
  // =====================================================
  function diaUtcDeDataBr(texto) {
    const achou = normalizarTexto(texto).match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
    if (!achou) return Number.NaN;
    const dia = Number(achou[1]);
    const mes = Number(achou[2]);
    const ano = Number(achou[3]);
    const data = new Date(Date.UTC(ano, mes - 1, dia));
    if (data.getUTCFullYear() !== ano || data.getUTCMonth() !== mes - 1 || data.getUTCDate() !== dia) {
      return Number.NaN;
    }
    return Math.floor(data.getTime() / 86400000);
  }

  function hojeComoDiaUtcLocal() {
    const agora = new Date();
    return Math.floor(Date.UTC(
      agora.getFullYear(),
      agora.getMonth(),
      agora.getDate(),
    ) / 86400000);
  }

  function blocoFinanceiroPorTitulo(tituloEsperado) {
    const alvo = normalizarComparacao(tituloEsperado);
    const titulo = Array.from(document.querySelectorAll('h5'))
      .find((elemento) => normalizarComparacao(elemento.textContent).includes(alvo));
    return titulo?.closest('.col-md-6') || titulo?.parentElement || null;
  }

  function parcelasFinanceirasDoBloco(tituloEsperado) {
    const bloco = blocoFinanceiroPorTitulo(tituloEsperado);
    if (!bloco) return [];

    return Array.from(bloco.querySelectorAll('.ui-grid-row'))
      .map((linha, indice) => {
        const celulas = Array.from(linha.querySelectorAll('[role="gridcell"] .ui-grid-cell-contents'));
        const valores = celulas.map((celula) => normalizarTexto(
          celula.getAttribute('title') || celula.textContent,
        ));
        if (valores.length < 2) return null;
        return {
          parcela: valores[0] || String(indice + 1),
          vencimento: valores[1] || '',
          valor: valores[2] || '',
        };
      })
      .filter(Boolean);
  }

  function analisarVencimentosDivergenciaFinanceira() {
    const erp = parcelasFinanceirasDoBloco('Dados gerados pelo ERP');
    const xml = parcelasFinanceirasDoBloco('Dados gerados pelo XML');
    const hoje = hojeComoDiaUtcLocal();

    if (!erp.length || !xml.length) {
      return {
        seguro: false,
        motivo: 'Não consegui ler as parcelas e vencimentos dos dois quadros (ERP e XML).',
        erp,
        xml,
      };
    }

    if (erp.length !== xml.length) {
      return {
        seguro: false,
        motivo: `Quantidade de parcelas diferente: ERP ${erp.length} x XML ${xml.length}.`,
        erp,
        xml,
      };
    }

    const erpPorParcela = new Map(erp.map((item) => [normalizarComparacao(item.parcela), item]));
    let maxDiferenca = 0;
    let todasIguais = true;

    for (let indice = 0; indice < xml.length; indice += 1) {
      const itemXml = xml[indice];
      const chave = normalizarComparacao(itemXml.parcela);
      const itemErp = erpPorParcela.get(chave) || erp[indice];
      if (!itemErp) {
        return { seguro: false, motivo: `Não encontrei no ERP a parcela ${itemXml.parcela}.`, erp, xml };
      }

      const diaErp = diaUtcDeDataBr(itemErp.vencimento);
      const diaXml = diaUtcDeDataBr(itemXml.vencimento);
      if (Number.isNaN(diaErp) || Number.isNaN(diaXml)) {
        return {
          seguro: false,
          motivo: `Não consegui interpretar o vencimento da parcela ${itemXml.parcela}: ERP ${itemErp.vencimento || '?'} x XML ${itemXml.vencimento || '?'}.`,
          erp,
          xml,
        };
      }

      if (diaErp < hoje || diaXml < hoje) {
        return {
          seguro: false,
          motivo: `Há vencimento já vencido na parcela ${itemXml.parcela}: ERP ${itemErp.vencimento} x XML ${itemXml.vencimento}.`,
          erp,
          xml,
        };
      }

      const diasAteErp = diaErp - hoje;
      const diasAteXml = diaXml - hoje;
      if (diasAteErp <= DIAS_PROXIMO_VENCIMENTO_FINANCEIRO || diasAteXml <= DIAS_PROXIMO_VENCIMENTO_FINANCEIRO) {
        return {
          seguro: false,
          motivo: `Vencimento muito próximo na parcela ${itemXml.parcela}: ERP ${itemErp.vencimento} (${diasAteErp} dia(s)) x XML ${itemXml.vencimento} (${diasAteXml} dia(s)). Exijo mais de ${DIAS_PROXIMO_VENCIMENTO_FINANCEIRO} dias para liberar automaticamente.`,
          erp,
          xml,
        };
      }

      const diferenca = Math.abs(diaXml - diaErp);
      maxDiferenca = Math.max(maxDiferenca, diferenca);
      if (diferenca !== 0) todasIguais = false;
      if (diferenca > MAX_DIFERENCA_VENCIMENTO_FINANCEIRO_DIAS) {
        return {
          seguro: false,
          motivo: `Vencimentos muito diferentes na parcela ${itemXml.parcela}: ERP ${itemErp.vencimento} x XML ${itemXml.vencimento} (${diferenca} dias).`,
          erp,
          xml,
        };
      }
    }

    return {
      seguro: true,
      erp,
      xml,
      todasIguais,
      maxDiferenca,
      resumo: todasIguais
        ? `Vencimentos ERP/XML iguais, não vencidos e com mais de ${DIAS_PROXIMO_VENCIMENTO_FINANCEIRO} dias de folga (${xml.map((item) => item.vencimento).join(', ')}).`
        : `Vencimentos ERP/XML não vencidos, com mais de ${DIAS_PROXIMO_VENCIMENTO_FINANCEIRO} dias de folga e dentro da tolerância de ${MAX_DIFERENCA_VENCIMENTO_FINANCEIRO_DIAS} dias (maior diferença: ${maxDiferenca} dia(s)).`,
    };
  }

  function opcaoStatusFinanceiro(select, codigo, trechoDescricao) {
    return Array.from(select?.options || []).find((opcao) => {
      const valor = normalizarComparacao(opcao.value).replace(/[_-]+/g, ' ');
      const descricao = normalizarComparacao(opcao.textContent);
      return valor.includes(normalizarComparacao(codigo).replace(/[_-]+/g, ' '))
        || descricao.includes(normalizarComparacao(trechoDescricao));
    }) || null;
  }

  function selecionarStatusFinanceiro(select, opcao) {
    if (!select || !opcao) return false;
    if (select.value !== opcao.value) {
      select.value = opcao.value;
      opcao.selected = true;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return select.value === opcao.value;
  }

  // CORREÇÃO v0.3.17:
  // esta rotina usa duas estabilizações independentes:
  // 1) datas_divergencia_financeira
  // 2) status_divergencia_financeira
  // Com o Map acima, uma não reinicia mais o relógio da outra.
  function tratarDivergenciaFinanceira() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('divergencia_financeira_prosseguir', erro);
      return;
    }
    if (carregamentoVisivel()) return;

    const select = document.querySelector('#select-status-divergencia-financeira');
    const botaoSalvar = document.querySelector('#btn-salvar-divergencia-financeira');
    const botaoProsseguir = document.querySelector('#btn-prosseguir-divergencia-financeira');
    if (!select || !botaoProsseguir) return;

    // Use Ctrl+F: SINCRONIZACAO FINANCEIRO V3.3
    // A EXTENSÃO decide a fonte após comparar vencimentos E valores.
    // Não duplicamos a regra antiga de diferença absoluta de 7 dias.
    // Antes de "Pronta=1", a extensão ainda pode estar montando o Angular.
    const raiz = document.documentElement;
    if (raiz.dataset.bsaDivergenciaFinanceiraPronta !== '1') {
      if (ficouEstavel('aguardando-extensao-financeira', 'aguardando-decisao', TEMPO_MAXIMO_EXTENSAO_FINANCEIRA_MS)) {
        pausarAutomacao('A extensão financeira v3.3 não confirmou a análise em 12 segundos. Confira se operacao.js carregou nesta URL (inclusive /flex//). Não avancei nem abortei a nota.', 'extensao_financeira_sem_resposta');
      }
      return;
    }

    const autorizada = raiz.dataset.bsaDivergenciaFinanceiraAutorizada === '1'
      && raiz.dataset.bsaDivergenciaFinanceiraBloqueada === '0';
    const motivoExtensao = normalizarTexto(raiz.dataset.bsaDivergenciaFinanceiraMotivo || '');
    const origemEscolhida = normalizarTexto(raiz.dataset.bsaDivergenciaFinanceiraFonte || '').toUpperCase();
    const versaoExtensao = normalizarTexto(raiz.dataset.bsaDivergenciaFinanceiraVersao || '');
    if (versaoExtensao !== '3.3') {
      pausarAutomacao('Extensão financeira desatualizada ou incompatível. É necessário operacao.js v3.3; não abortei a NF.', 'extensao_financeira_incompativel');
      return;
    }
    if (!autorizada || !['XML', 'ERP'].includes(origemEscolhida)) {
      crfAcumular('financeira',`Divergência financeira não autorizada: ${motivoExtensao || 'sem fonte validada'}`);
      abortarAutomaticamente(crfMotivo(crfExecAtual()));
      return;
    }

    const opcaoEscolhida = opcaoStatusFinanceiro(
      select,
      origemEscolhida === 'XML' ? 'ACATAR_XML' : 'ACATAR_ERP',
      origemEscolhida === 'XML' ? 'utilizar os dados gerados pelo xml' : 'utilizar os dados gerados pelo erp',
    );
    if (!opcaoEscolhida) {
      pausarAutomacao(`A extensão autorizou ${origemEscolhida}, mas esta opção não existe na página. Nota não abortada.`, 'financeiro_opcao_ausente');
      return;
    }
    const assinaturaDecisao = `${origemEscolhida}|${opcaoEscolhida.value}|${motivoExtensao}`;
    if (!ficouEstavel('decisao-financeira-v33', assinaturaDecisao, 700)) return;
    const resumoFinanceiro = motivoExtensao;

    const estado = lerEstado();
    const nota = notaAtual(estado);
    if (!nota) return;

    const jaEscolhido = select.value === opcaoEscolhida.value;
    const chaveEscolha = `${nota.nfKey}:divergencia_financeira:escolheu_${origemEscolhida.toLowerCase()}`;
    const chaveSalvar = `${nota.nfKey}:divergencia_financeira:salvou_${origemEscolhida.toLowerCase()}`;

    if (!jaEscolhido) {
      if (!selecionarStatusFinanceiro(select, opcaoEscolhida)) {
        pausarAutomacao(
          `Não consegui selecionar “Utilizar os dados gerados pelo ${origemEscolhida}”. ${resumoFinanceiro}`,
          'decisao_divergencia_financeira',
        );
        return;
      }

      alterarEstado((atual) => ({
        ...atual,
        tentativas: { ...atual.tentativas, [chaveEscolha]: 1 },
        etapa: 'selecionando_divergencia_financeira_por_vencimento',
        mensagem: `${resumoFinanceiro} ${origemEscolhida} selecionado conforme extensão financeira v3.3.`,
      }));
      return;
    }

    const descricaoAtual = normalizarTexto(select.selectedOptions?.[0]?.textContent || select.value);
    const assinaturaStatus = `${select.value}|${descricaoAtual}|${botaoProsseguir.disabled}|${botaoSalvar?.disabled || false}`;
    if (!ficouEstavel('status_divergencia_financeira', assinaturaStatus, 900)) return;

    if (botaoPronto(botaoProsseguir)) {
      solicitarAcao(
        `${nota.nfKey}:divergencia_financeira:prosseguir`,
        'divergencia_financeira_prosseguir',
        `${resumoFinanceiro} Usando dados do ${origemEscolhida}; clicando em Prosseguir.`,
        botaoProsseguir,
      );
      return;
    }

    // Quando o status ainda está Pendente, a Bluesoft exige salvar a escolha
    // antes de habilitar Prosseguir. Esse clique não troca de tela, por isso é
    // controlado separadamente de solicitarAcao().
    const jaSalvou = Number(estado.tentativas[chaveSalvar] || 0) >= 1;
    if (!jaSalvou && botaoPronto(botaoSalvar)) {
      try {
        clicarElemento(botaoSalvar);
        alterarEstado((atual) => ({
          ...atual,
          tentativas: { ...atual.tentativas, [chaveSalvar]: 1 },
          etapa: 'salvando_divergencia_financeira_por_vencimento',
          mensagem: `${origemEscolhida} selecionado pela regra de vencimento; salvando a decisão antes de Prosseguir.`,
        }));
      } catch (erroClique) {
        pausarAutomacao(
          `Não consegui salvar a escolha financeira: ${normalizarTexto(erroClique?.message || erroClique)}`,
          'decisao_divergencia_financeira',
        );
      }
      return;
    }

    if (jaSalvou) {
      const estadoAtual = lerEstado();
      const momento = estadoAtual.atualizadoEm ? Date.parse(estadoAtual.atualizadoEm) : 0;
      if (momento && Date.now() - momento > 15000) {
        pausarAutomacao(
          `A escolha “${descricaoAtual}” foi salva, mas a Bluesoft não habilitou Prosseguir. ${resumoFinanceiro}`,
          'decisao_divergencia_financeira',
        );
      }
    }
  }

  // 0.5.46: retry exclusivamente de leitura, após Retomar explícito.
  function crfPodeRepetirLeitura(r, p, rel, sessao, checkboxMarcado, statusOriginal, statusAtual, descricaoLimpa) {
    return !!r && !!p && !!rel && !!sessao && r.retomarLeituraId === p.id && !r.repeticoesLeitura &&
      !r.autorizacao && Array.isArray(r.bloqueios) && r.bloqueios.length === 0 &&
      rel.estado === 'erro' && !rel.completa && rel.analisados < rel.totalDivergencias &&
      rel.impeditivos === 0 && rel.aprovacoesConfirmadas === 0 && rel.aprovados.length === 0 &&
      /^Auditoria do item não confirmada: A leitura da grade Divergências ainda está sendo calculada para o item atual\.?$/i.test(rel.motivo || '') &&
      sessao.v === 1 && sessao.id === rel.execucao && sessao.nfKey === r.nfKey &&
      sessao.cid === p.cid && sessao.pedidoRobo === p.id && sessao.execucaoRobo === r.id &&
      sessao.fase === 'erro' && sessao.motivo === rel.motivo && sessao.pendente === null &&
      Array.isArray(sessao.keys) && sessao.keys.length === rel.totalDivergencias &&
      sessao.itens && Object.keys(sessao.itens).length === rel.analisados &&
      sessao.aprovados && Object.keys(sessao.aprovados).length === 0 &&
      checkboxMarcado === false && statusOriginal === statusAtual && descricaoLimpa === true;
  }

  function tratarDivergenciaItens() {
    const erro = mensagemErroVisivel();
    if (erro) {
      falharEFechar('divergencia_itens_prosseguir', erro);
      return;
    }
    if (carregamentoVisivel()) return;

    const form = document.querySelector('#formDivergencia[action*="salvarDivergencia"]');
    const produtos = document.querySelector('#nfItemDivergenciaKeyProximo');
    const status = document.querySelector('#statusDivergenciaNotaFiscalKey');
    const statusAtual = document.querySelector('input[name="statusDivergenciaNotaFiscalKeyAtual"]');
    const botao = document.querySelector('#btn-prosseguir');
    if (!form || !produtos || !status || !statusAtual || !botao) return;
    // A grade é avaliada mesmo com AutoAprovar desligado. Não registrar antes do aborto.

    const r=crfExecAtual(), nota=notaAtual();
    if(!r){pausarAutomacao('CRF: execução ausente. Reinicie a fila na nova versão.');return;}
    // CRF 0.5.40: o formulário nativo é substituído na troca de item.
    // Uma ausência transitória não revoga a autorização da execução em andamento.
    const w=document.querySelector('#bsa-auto-aprovacao-wrapper');
    const checkbox=w?.querySelector('input[type="checkbox"]');
    const cid=form.querySelector('[name="conversationId"]')?.value;
    let p=r.pedidoVarredura;
    // Sessão diferente continua sendo motivo de pausa imediata, mesmo sem wrapper.
    if(p&&cid&&p.cid!==cid){pausarAutomacao('CRF: sessão da varredura mudou; não repetir aprovações.');return;}
    const assinaturaPonte=`${r.nfKey}|${r.id}|${p?.id||'inicio'}`;
    const pontePronta=!!w&&!!checkbox&&w.dataset.crfProtocolo==='2';
    if(!pontePronta){
      const detalhe=!w?'controle ausente':!checkbox?'checkbox ausente':`protocolo ${w.dataset.crfProtocolo||'ausente'} (esperado 2)`;
      if(p){
        if(ficouEstavel('crf_ponte_sem_prova',assinaturaPonte,60000))pausarAutomacao(`CRF: comunicação com a varredura interrompida há 60 s (${detalhe}). Pedido já solicitado; não repetir aprovações.`);
      }else if(ficouEstavel('crf_ext_ausente',assinaturaPonte,12000))pausarAutomacao(`CRF: extensão de divergências indisponível (${detalhe}). Nenhuma varredura solicitada nesta execução.`, 'extensao_divergencias_ausente');
      return;
    }
    estabilidadePorChave.delete('crf_ext_ausente');
    if(!cid){pausarAutomacao('CRF: sessão da divergência não identificada.');return;}
    if(!p){
      if(!ficouEstavel('crf_iniciar_varredura',`${r.id}|${cid}|${produtos.options.length}`,1200))return;
      if(checkbox.checked){pausarAutomacao('CRF: outra varredura já ativa; não vou assumir a execução.');return;}
      p={id:ABA_ID+'-'+Date.now(),nfKey:r.nfKey,execucaoRobo:r.id,cid,em:Date.now(),somenteAnalise:!lerAjustes().autoAprovacaoDivergencias||r.bloqueios.length>0};
      crfAtualizar(x=>({...x,pedidoVarredura:p}));
      w.dataset.crfPedidoRobo=JSON.stringify(p);
      clicarElemento(checkbox);return;
    }
    let rel;try{rel=JSON.parse(w.dataset.crfVarredura||'null');}catch(_){}
    if(!crfRelatorioValido(rel,p,cid)){
      // Mesmo relógio da ausência do wrapper. Só um relatório válido o zera.
      // Não contar desde o início do pedido: o DOM pode ser reconstruído muitas vezes.
      if(ficouEstavel('crf_ponte_sem_prova',assinaturaPonte,60000))pausarAutomacao('CRF: 60 s sem relatório válido da varredura solicitada. Não avançar nem repetir aprovações.');return;
    }
    estabilidadePorChave.delete('crf_ponte_sem_prova');
    if(['varrer','aprovar','concluida'].includes(rel.estado)){
      if(Date.now()-rel.atualizadoEm>60000)pausarAutomacao('CRF: varredura sem progresso; confira a tela antes de retomar.');
      return;
    }
    if(!['bloqueada','erro','interrompida','somente_analise'].includes(rel.estado)){pausarAutomacao('CRF: estado de varredura desconhecido.');return;}
    if (r.retomarLeituraId === p.id) {
      let sessao; try { sessao = JSON.parse(sessionStorage.getItem('crf:divergencias:varredura:v1') || 'null'); } catch {}
      const descricao = form.querySelector('[name="descricaoDivergencia"]');
      const podeRepetir = crfPodeRepetirLeitura(r, p, rel, sessao, checkbox.checked, statusAtual.value, status.value, !descricao || descricao.value === descricao.defaultValue);
      if (podeRepetir) {
        crfAtualizar(x => ({ ...x, pedidoVarredura: null, retomarLeituraId: null, repeticoesLeitura: 1 }));
        estabilidadePorChave.delete('crf_iniciar_varredura');
        registrar('CRF: nova varredura de leitura após Retomar; tentativa única, sem aprovações anteriores confirmadas nesta execução.', 'info');
        return;
      }
      crfAtualizar(x => ({ ...x, retomarLeituraId: null }));
      if (!r.bloqueios.length && !rel.impeditivos) {
        pausarAutomacao('CRF: varredura encerrada; nova leitura não autorizada (limite de uma tentativa ou segurança da execução). Confira a tela ou use Pular f. téc. com AutoAbortar. Motivo original: ' + rel.motivo, 'varredura_tecnica_encerrada');
        return;
      }
    }
    crfConsumirVarredura(rel);
    const atual=crfExecAtual();
    const tecnico=!rel.completa||rel.inconclusivos>0||['erro','interrompida'].includes(rel.estado);
    if(atual.bloqueios.length){abortarAutomaticamente(crfMotivo(atual),{falhaTecnica:tecnico});return;}
    pausarAutomacao(tecnico?'CRF: varredura inconclusiva. '+rel.motivo:'CRF: somente análise concluída, sem autorização para aprovar.', tecnico ? 'varredura_tecnica_encerrada' : 'decisao_manual_necessaria');
  }

  function tratarFinalRomaneio() {
    const formRomaneio = document.querySelector('#formRomaneio[action*="salvarRomaneio"]');
    const salvarRomaneio = document.querySelector('#btnSalvarRomaneioMantendoNaMesmaTela');
    if (!formRomaneio || !salvarRomaneio) return;

    const estado = lerEstado();
    if (estado.etapa === 'aguardando_fechamento_romaneio') return;
    const nota = notaAtual(estado);
    const nfKey = somenteNumeros(nota?.nfKey);
    const nfKeyComprovada = nfKeyDaPagina() || lerNfKeyRegistradaNaJanela();
    if (!nfKey || nfKey !== nfKeyComprovada) {
      pausarAutomacao('Não foi possível comprovar a identidade da NF no Romaneio (URL/campo/sessionStorage); Shift+A NÃO foi enviado.');
      return;
    }

    const r=crfExecAtual(estado,nota), decisao=crfDecisaoFinal(r);
    if(!decisao.ok){if(decisao.tecnica)pausarAutomacao('CRF: '+decisao.motivo);else abortarAutomaticamente(decisao.motivo);return;}
    const botaoAutoLib = document.getElementById('btnAutoLiberarRecebimento');
    if (!botaoAutoLib || botaoAutoLib.disabled || botaoAutoLib.dataset.crfProtocolo!=='2') {
      if (ficouEstavel('romaneio_aguardando_autolib', nfKey, 8000)) {
        pausarAutomacao('O botão LIBERAR PARA RECEBER da extensão v1.0.9 não apareceu no Romaneio.');
      }
      return;
    }

    // Usa o MESMO atalho da extensão; não abre Status nem salva nada pelo robô.
    const solicitadoEm = Date.now();
    crfAtualizar(x=>({...x,autorizacao:{nfKey,execucao:x.id,em:solicitadoEm}}));
    window.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'A', code: 'KeyA', shiftKey: true, bubbles: true, cancelable: true,
    }));

    let operacaoId = '';
    try {
      const sinal = JSON.parse(localStorage.getItem(CHAVE_SINAL_AUTOLIB) || 'null');
      if (String(sinal?.nfKey) === nfKey
        && typeof sinal?.operacaoId === 'string'
        && Number(sinal?.criadoEm) >= solicitadoEm - 1500) {
        operacaoId = sinal.operacaoId;
      }
    } catch {}
    if (!operacaoId) {
      pausarAutomacao('Shift+A enviado, mas a AutoLib não confirmou o início. Confira o Romaneio antes de retomar.');
      return;
    }

    salvarEstado({
      ...lerEstado(),
      etapa: 'aguardando_fechamento_romaneio',
      ultimaTela: 'final_romaneio',
      liberacaoRomaneioId: operacaoId,
      liberacaoRomaneioIniciadaEm: solicitadoEm,
      mensagem: 'Shift+A enviado. Aguardando o retorno nativo do Salvar ou a confirmacao Receber da propria nota na consulta.',
      acaoAtual: '',
      acaoSolicitadaEm: 0,
      aberturaSolicitadaEm: 0,
    });
    atualizarNotaAtual(item => ({
      ...item,
      status: 'liberando_romaneio',
      detalheStatus: 'AutoLib iniciada via Shift+A; aguardando confirmação.',
    }));
    registrar(`AutoLib acionada via Shift+A para NF ${nfKey}; aguardando fechamento e confirmação.`, 'info');
  }

  function limparTentativaAtual(etapa) {
    alterarEstado((estado) => {
      const nota = notaAtual(estado);
      if (!nota) return estado;
      const tentativas = { ...estado.tentativas };
      delete tentativas[`${nota.nfKey}:${etapa}`];
      return { ...estado, tentativas };
    });
  }

  function iconeStatusPendenteDaLinha(linha) {
    return Array.from(linha?.querySelectorAll('[onclick*="alterarStatusDeRecebimento"]') || [])
      .find((elemento) => {
        const texto = normalizarComparacao(
          `${elemento.textContent} ${elemento.getAttribute('title')} ${elemento.querySelector('[title]')?.getAttribute('title')}`,
        );
        return texto.includes('pendente');
      }) || null;
  }

  function linhaBrutaPeloNfKey(nfKey) {
    const chave = somenteNumeros(nfKey);
    if (!chave || paginaAtual() !== 'consulta') return null;

    return linhasBrutasDaConsulta()
      .find((linha) => somenteNumeros(nfKeyDaLinha(linha)) === chave)
      || null;
  }

  function concluirStatusRecebimentoConfirmado(nota, motivo) {
    if (!nota) return false;

    limparTentativaAtual('status_recebimento_salvar');

    // FIREBASE STATUS RECEBIMENTO
    limparStatusFirebasePendente(nota.nfKey);
    gravarStatusRecebimentoFirebaseDiscretamente(nota, 'Receber');

    finalizarNotaAtual(
      'concluida',
      motivo,
    );

    return true;
  }

  // O fechamento não é prova do salvamento e tampouco deve bloquear uma NF
  // comprovadamente salva. Requisitos: (1) sinal Salvar da MESMA operação;
  // (2) mesma nfKey na consulta; (3) status Receber estável. Só então tentamos
  // fechar o popup pelo controlador e avançar a fila, sem repetir Salvar.
  function fecharJanelaDeNotaConfirmada() {
    const popup = janelaNota;
    if (!popup) return;
    try {
      if (!popup.closed) popup.close();
      if (!popup.closed) {
        // Uma segunda tentativa isolada não repete qualquer ação financeira.
        window.setTimeout(() => {
          try { if (!popup.closed) popup.close(); } catch {}
        }, 350);
      }
    } catch (erro) {
      console.warn('[Robô Lançador] Popup confirmado, mas o navegador bloqueou o fechamento:', erro);
    }
    // A próxima NF não fica bloqueada por uma janela antiga já confirmada.
    janelaNota = null;
  }

  // A Bluesoft pode retirar a nota da grade após o Salvar.
  // Se houver sinal válido da AutoLib mas não houver status verificável,
  // a fila segue como NÃO CONFIRMADA, nunca como Receber, sem escrever Firebase.
  function liberarNotaSalvaSemComprovacao(estado, nota) {
    if (!lerAjustes().autoAbortar) {
      pausarPorAutoAbortarDesligado(
        `Salvar sinalizado para nfKey ${nota.nfKey}, mas sem status Receber na grade. `
        + 'Não repetirei Salvar/Shift+A; confira a operação antes de retomar.'
      );
      return true;
    }
    fecharJanelaDeNotaConfirmada();
    finalizarNotaAtual('nao_confirmada',
      `AutoLib informou que Salvar foi acionado para nfKey ${nota.nfKey}, mas a NF não está na grade para confirmar Receber. Não registrei recebimento no Firebase. Verifique posteriormente na Bluesoft.`);
    return true;
  }

  function confirmarLiberacaoRomaneioPelaConsulta(estado) {
    if (estado.etapa !== 'aguardando_fechamento_romaneio') return false;
    const nota = notaAtual(estado);
    if (!nota) return true;
    const inicio = Number(estado.liberacaoRomaneioIniciadaEm || 0);
    const nfKey = somenteNumeros(nota.nfKey);
    let sinalValido = false;
    let salvarAcionadoEm = 0;
    try {
      const sinal = JSON.parse(localStorage.getItem(CHAVE_SALVAR_AUTOLIB) || 'null');
      salvarAcionadoEm = Number(sinal?.acionadoEm || 0);
      sinalValido = String(sinal?.nfKey) === nfKey
        && sinal?.operacaoId === estado.liberacaoRomaneioId
        && Number(sinal?.acionadoEm) >= inicio;
    } catch {}

    // Retorno NATIVO da Bluesoft (setReturnBuscar + close) observado no Status.
    // A grade pode ter sido substituida pelo JSON; a identidade vem da nfKey
    // original e do operacaoId exclusivo criado no Shift+A. Clique sozinho
    // em Salvar NUNCA entra por este caminho.
    let retornoNativoValido = false;
    try {
      const retorno = JSON.parse(localStorage.getItem(CHAVE_CONFIRMACAO_NATIVA_AUTOLIB) || 'null');
      const confirmadoEm = Number(retorno?.confirmadoEm || 0);
      retornoNativoValido = sinalValido
        && String(retorno?.nfKey) === nfKey
        && retorno?.operacaoId === estado.liberacaoRomaneioId
        && Number(retorno?.acionadoEm) === salvarAcionadoEm
        && retorno?.fechamentoNativo === true
        && retorno?.atualizacaoNativa === true
        && retorno?.origem === 'bluesoft_retorno_nativo'
        && confirmadoEm >= salvarAcionadoEm
        && confirmadoEm >= inicio
        && Date.now() >= confirmadoEm
        && Date.now() - confirmadoEm < 90000;
    } catch {}
    if (retornoNativoValido) {
      fecharJanelaDeNotaConfirmada();
      concluirStatusRecebimentoConfirmado(
        nota,
        'AutoLib: Bluesoft executou o retorno nativo do Salvar (atualizacao da consulta e fechamento do Status), NF '+nfKey+' confirmada por operacaoId.'
      );
      return true;
    }

    const romaneioFechou = Boolean(janelaNota && janelaNota.closed);
    if (sinalValido && !carregamentoVisivel() && document.querySelector('#formIndex, #dados, #dadosNotaFiscal')) {
      const linha = linhaBrutaPeloNfKey(nfKey);
      // Uma pesquisa nova pode remover a linha da grade sem que a NF
      // tenha sido recebida. NUNCA confundir linha ausente com sucesso.
      const aindaPendente = linha && iconeStatusPendenteDaLinha(linha);
      const statusNaGrade = linha ? estadoDaLinhaConsultaJson(linha) : null;
      const textoStatus = normalizarComparacao(statusNaGrade?.statusRecebimento || '');
      const statusRecebido = Boolean(
        linha && !aindaPendente && !statusNaGrade.canceladaSefaz && (
          statusNaGrade.recebimentoConfirmado ||
          /^(receber|recebido|recebida|recebimento concluido)\b/.test(textoStatus)
        )
      );
      if (statusRecebido) {
        const assinatura = `${nfKey}|${estado.liberacaoRomaneioId}|status-receber-confirmado`;
        if (ficouEstavel(`autolib-confirmada:${nfKey}`, assinatura, 1200)) {
          fecharJanelaDeNotaConfirmada();
          concluirStatusRecebimentoConfirmado(
            nota,
            'AutoLib: Salvar sinalizado, NF confirmada como Receber na consulta; janela encerrada pelo controlador.',
          );
        }
        return true;
      }
    }

    // Depois do sinal de Salvar, a linha pode sair da grade por filtro ou
    // atualização do ERP. Nunca esperamos indefinidamente nem supomos êxito.
    // Evitamos repetir Salvar/Shift+A; avançamos como não confirmada.
    if (sinalValido && !carregamentoVisivel() && !linhaBrutaPeloNfKey(nfKey)
      && salvarAcionadoEm && Date.now() - salvarAcionadoEm >= Math.max(TEMPO_ACEITAR_SEM_COMPROVACAO_MS, TEMPO_MAXIMO_LIBERACAO_ROMANEIO)) {
      return liberarNotaSalvaSemComprovacao(estado, nota);
    }

    const inicioLimite = sinalValido ? Math.max(inicio, salvarAcionadoEm) : inicio;
    if (inicioLimite && Date.now() - inicioLimite >= TEMPO_MAXIMO_LIBERACAO_ROMANEIO) {
      pausarAutomacao(
        'AutoLib sem retorno nativo ou confirmação Receber na consulta após o limite. Não repeti Shift+A nem Salvar para evitar duplicidade. Confira a Bluesoft.',
        'autolib_sem_confirmacao',
      );
      return true;
    }

    const mensagem = !sinalValido
      ? 'Shift+A acionado; aguardando a extensão confirmar Salvar.'
      : !linhaBrutaPeloNfKey(nfKey)
        ? 'Salvar acionado; NF saiu da grade. Aguardando confirmacao nativa da Bluesoft para nao registrar OK indevidamente.'
        : romaneioFechou
          ? 'Romaneio fechado; aguardando o status Receber na consulta.'
          : 'Salvar acionado; aguardando status Receber na consulta para fechar o Romaneio.';
    if (estado.mensagem !== mensagem) salvarEstado({ ...estado, mensagem });
    return true;
  }

  function monitorarConsulta() {
    const estado = lerEstado();
    if (preCadastroEmCurso && !mesmaExecucaoCadastroPre(preCadastroEmCurso, estado, notaAtual(estado))) cancelarCadastroPre();
    if (!estado.executando || !estado.fila.length) return;
    if (estado.indiceAtual >= estado.fila.length || estado.etapa === 'fila_concluida') return;

    if (estado.controladorId && estado.controladorId !== ABA_ID) return;
    if (estado.pausado) {
      adiarFalhaTecnicaPeloControlador(estado);
      return;
    }

    if (confirmarLiberacaoRomaneioPelaConsulta(estado)) return;
    if (janelaNota && janelaNota.closed && (estado.recuperacaoPedidos && ['voltando', 'desvinculando'].includes(estado.recuperacaoPedidos.fase)
      || /:pedidos:vincular$/.test(estado.acaoAtual || ''))) {
      pausarFalhaTecnicaPedidos('A janela fechou antes da confirmação da operação de pedidos. Confira a NF antes de continuar.');
      return;
    }

    if (['pesquisando_chave', 'aguardando_comprador_chave'].includes(estado.etapa)) {
      acompanharPesquisaDaChaveAtual();
      return;
    }

    if (['fila_mapeada', 'proxima_nota', 'repetir_abertura', ETAPA_PRE_CADASTRO].includes(estado.etapa)) {
      prepararOuAbrirNotaAtual();
      return;
    }

    if (estado.etapa === 'abrindo_tela_recebimento') {
      const inicio = Number(estado.aberturaSolicitadaEm || 0);
      if (inicio && Date.now() - inicio >= TEMPO_MAXIMO_ABERTURA) {
        if (estado.recuperacaoPedidos) { pausarFalhaTecnicaPedidos('A janela da NF não respondeu durante a recuperação de pedidos.'); return; }
        if (!lerAjustes().autoAbortar) {
          pausarPorAutoAbortarDesligado('A tela de recebimento não respondeu dentro de 20 segundos.');
          return;
        }
        if (janelaNota && !janelaNota.closed) {
          try {
            janelaNota.close();
          } catch {
            // A segunda tentativa reutilizará o mesmo nome de janela.
          }
        }
        janelaNota = null;
        falharEtapa('abrir_recebimento', 'A tela não respondeu dentro de 20 segundos.');
      }
    }

  }

  // V0.5.25: o retorno nativo "Nenhum pedido foi encontrado" pode ser
  // resultado definitivo da recuperação, e não falha de comunicação.
  // Exige mensagem exclusiva, identidade e a tela vazia já reconhecida.
  // Nunca usa apenas a ausência temporária do X ou uma grade ainda montando.
  function tratarSemPedidoNativoNaRecuperacao(tela, estado, rec) {
    const nota = notaAtual(estado);
    const nf = somenteNumeros(nota?.nfKey);
    const chave = `sem_pedido_nativo_recuperacao:${nf}:${rec?.iniciadaEm || 0}`;
    const form = document.querySelector('#formExibePedidos');
    const erro = normalizarComparacao(mensagemErroVisivel());
    const nfForm = somenteNumeros(form?.querySelector('input[name="nfKey"], input[name="notaFiscalKey"]')?.value);
    const botaoOutros = Array.from(form?.querySelectorAll('button') || [])
      .find(botao => String(botao.getAttribute('onclick') || '').includes('vincularOutrosPedidos'));
    const comprovado = rec && ['voltando', 'desvinculando'].includes(rec.fase)
      && nf && somenteNumeros(rec.nfKey) === nf
      && tela === 'pedidos_sem_pedido' && form && botaoOutros
      && !carregamentoVisivel() && !erroFatalDaPagina()
      && /^nenhum pedido foi encontrado[.!]?$/.test(erro)
      && nfForm === nf && nfKeyDaPagina() === nf
      && !document.querySelector('#dadosPedidos tbody tr, input[name="pedidoKeys"], '
        + '#formPedidos, #formExibeItensNaoPedidos, #btnVincular, #btnProsseguirParaEditarItens, '
        + '[onclick*="desvincularPedido"]');
    if (!comprovado) {
      estabilidadePorChave.delete(chave);
      return false;
    }
    // Espera a mesma prova permanecer na tela por 1,8s. Enquanto isso,
    // não deixar o tratamento genérico de erros antecipar a pausa técnica.
    if (!ficouEstavel(chave, `${nf}|${nfForm}|${erro}|${rec.fase}`, 1800)) return true;
    registrar('Bluesoft confirmou ausência de pedidos durante a recuperação; tela vazia estabilizada. Nenhum X ou vínculo será repetido.', 'info');
    registrarFalhaCorrecaoPedidos('Sem pedido: Nenhum pedido foi encontrado pela Bluesoft após a recuperação.', true);
    return true;
  }

  function monitorarFluxoRecebimento() {
    const estado = lerEstado();
    if (documentoEncerradoParaRobo) return;
    if (!estado.executando || estado.pausado || !notaAtual(estado)) return;
    if (document.readyState !== 'complete') return;
    if (!conferirIdentidadeDaNota()) return;

    const rec = recuperacaoPedidosDaNota(notaAtual(estado), estado);
    const emCorrecao = rec && ['voltando', 'desvinculando'].includes(rec.fase);
    const acaoPedidos = /:recuperacao_pedidos:|:pedidos:(?:vincular|buscar_outros)$/.test(estado.acaoAtual || '');
    // A tela de vínculos vazia pode ser o retorno da tentativa de vínculo.
    // Não esperar 60s ignorando um botão nativo de pesquisa disponível.
    if (!emCorrecao && acaoPedidos && !carregamentoVisivel() && !erroFatalDaPagina()
      && detectarTelaDoFluxo() === 'pedidos_sem_pedido') {
      // Durante o clique anterior, aguardar a troca do documento (ou a
      // resposta nativa explícita); não atuar sobre uma montagem transitória.
      tratarPedidosSemPedido();
      // O retorno antecipado desta tela não pode impedir o watchdog.
      const depois = lerEstado();
      if (depois.executando && !depois.pausado && depois.acaoAtual === estado.acaoAtual &&
        crfBuscaOutrosExpirou(depois)) {
        crfEncerrarCapturaBuscaOutros();
        pausarFalhaTecnicaPedidos('A busca de pedidos não retornou confirmação em 60 segundos; ausência de pedidos não comprovada.');
      }
      return;
    }
    if (emCorrecao) {
      const telaCorrecao = detectarTelaDoFluxo();
      const desde = Number(rec.aguardandoDesde || estado.acaoSolicitadaEm || rec.iniciadaEm || 0);
      // Resultado negativo nativo comprovado também encerra a recuperação.
      if (tratarSemPedidoNativoNaRecuperacao(telaCorrecao, estado, rec)) return;
      // Primeiro conferir resultado positivo, mesmo se o relógio venceu.
      if (!carregamentoVisivel() && telaCorrecao === 'selecao_pedidos' && conferirRetornoASelecaoAposCorrecao()) {
        const atual = lerEstado();
        salvarEstado({ ...atual, acaoAtual: '', acaoSolicitadaEm: 0, ultimaTela: '' });
        return;
      }
      if (lerEstado().pausado) return;
      if (desde && Date.now() - desde >= TEMPO_MAXIMO_CORRECAO_PEDIDOS) {
        pausarFalhaTecnicaPedidos(`A Bluesoft não confirmou a etapa de recuperação em 60 segundos${rec.pedidoPendente ? ` (pedido ${rec.pedidoPendente})` : ''}.`);
        return;
      }
      if (carregamentoVisivel()) return;
      if (mensagemErroVisivel() || erroFatalDaPagina()) {
        pausarFalhaTecnicaPedidos(`A Bluesoft respondeu com erro durante a recuperação: ${mensagemErroVisivel() || erroFatalDaPagina()}.`);
        return;
      }
      if (document.querySelector('#formExibePedidos')) tratarDesvinculacaoCorretivaDePedidos();
      return; // Nunca tratar DOM transitório como ausência de pedido.
    }
    if (acaoPedidos && Number(estado.acaoSolicitadaEm || 0) > 0
      && Date.now() - Number(estado.acaoSolicitadaEm) >= TEMPO_MAXIMO_CORRECAO_PEDIDOS) {
      pausarFalhaTecnicaPedidos('A Bluesoft não confirmou a vinculação em 60 segundos.');
      return;
    }
    if (!acaoPedidos && estado.acaoAtual
      && Number(estado.acaoSolicitadaEm || 0) > 0
      && Date.now() - Number(estado.acaoSolicitadaEm) >= TEMPO_MAXIMO_TRANSICAO) {
      const etapaFalha = String(estado.etapa || '').replace(/^executando_/, '') || 'transicao_recebimento';
      falharEFechar(etapaFalha, 'A Bluesoft permaneceu mais de 20 segundos sem concluir o avanço solicitado.');
      return;
    }

    const erroFatal = erroFatalDaPagina();
    if (erroFatal) {
      if (acaoPedidos) { pausarFalhaTecnicaPedidos(`A página respondeu com erro durante o vínculo (${erroFatal}).`); return; }
      falharEFechar('abrir_recebimento', `A página respondeu com erro (${erroFatal}).`);
      return;
    }

    const tela = detectarTelaDoFluxo();
    if (acaoPedidos && (carregamentoVisivel() || tela === 'recebimento_desconhecido' || tela === 'pedidos_sem_pedido')) return;
    if (acaoPedidos && tela === 'selecao_pedidos' && estado.acaoAtual.endsWith(':pedidos:vincular')) {
      if (mensagemErroVisivel()) pausarFalhaTecnicaPedidos(`Erro após solicitar vínculo: ${mensagemErroVisivel()}`);
      return; // solicitação já enviada: não repita o vínculo nem interprete a seleção antiga
    }
    const mensagens = {
      dados_basicos: 'Aguardando os dados básicos e as datas estabilizarem.',
      rodape_calculo_imposto: 'Tela de cálculo do imposto reconhecida; aguardando os valores estabilizarem para Prosseguir.',
      frete: 'Aguardando a Bluesoft terminar os ajustes automáticos do frete.',
      selecao_pedidos: 'Aguardando a análise automática selecionar o pedido correto.',
      pedidos_sem_pedido: 'Nenhum vínculo atual; buscando pedidos disponíveis antes de classificar.',
      pedidos_vinculados: 'Conferindo se restou algum item sem vínculo.',
      itens_nao_encontrados: 'Itens não encontrados no(s) pedido(s): tentando uma única correção do vínculo; se persistir, abortando a nota.',
      divergencia_regras_fiscais_regra_diferente: 'Divergência fiscal com opção “Prosseguir com regras diferentes”; esta opção só será tentada uma vez.',
      divergencia_regras_fiscais: 'Conferindo divergências de regras fiscais antes de reprocessar os pedidos.',
      itens_impostos: 'Tela de impostos reconhecida; preparando avanço direto.',
      itens_bloqueados_custo_preco: 'Itens bloqueados por diferença de custo/preço; aplicando a política escolhida antes da fila.',
      totalizacao: 'Conferindo diferenças e itens não pedidos na totalização.',
      divergencia_financeira: 'Conferindo o status de aprovação da divergência financeira.',
      divergencia_itens: 'Conferindo o status já salvo da divergência de cada produto.',
      final_romaneio: 'Romaneio final reconhecido.',
      nota_indisponivel_recebimento: 'Nota não está mais disponível para recebimento; confirmando antes de pular para a próxima.',
      recebimento_desconhecido: 'Aguardando a Bluesoft terminar de montar a próxima tela.',
    };
    reconhecerTelaNoEstado(tela, mensagens[tela] || `Tela reconhecida: ${tela}.`);

    if (tela === 'dados_basicos') tratarDadosBasicos();
    else if (tela === 'rodape_calculo_imposto') tratarRodapeCalculoImposto();
    else if (tela === 'frete') tratarFrete();
    else if (tela === 'selecao_pedidos') tratarSelecaoPedidos();
    else if (tela === 'pedidos_sem_pedido') tratarPedidosSemPedido();
    else if (tela === 'pedidos_vinculados') tratarPedidosVinculados();
    else if (tela === 'itens_nao_encontrados') tratarItensNaoEncontrados();
    else if (tela === 'divergencia_regras_fiscais_regra_diferente') tratarProsseguirComRegraDiferente();
    else if (tela === 'divergencia_regras_fiscais') tratarDivergenciaRegrasFiscais();
    else if (tela === 'itens_impostos') tratarItensImpostos();
    else if (tela === 'itens_bloqueados_custo_preco') tratarItensBloqueadosCustoPreco();
    else if (tela === 'totalizacao') tratarTotalizacao();
    else if (tela === 'divergencia_financeira') tratarDivergenciaFinanceira();
    else if (tela === 'divergencia_itens') tratarDivergenciaItens();
    else if (tela === 'final_romaneio') tratarFinalRomaneio();
    else if (tela === 'nota_indisponivel_recebimento') {
      const assinatura = [
        nfKeyDaPagina(),
        Boolean(document.querySelector('#formConsultaNotaFiscal')),
        Boolean(document.querySelector('#tab')),
        normalizarTexto(document.title),
      ].join('|');

      if (ficouEstavel('nota_indisponivel_recebimento', assinatura, 1600)) {
        pularNotaIndisponivelAutomaticamente(
          'Nota não está mais disponível no fluxo de recebimento (provavelmente já finalizada, cancelada ou alterada por outro usuário). Nota ignorada automaticamente.'
        );
      }
    }
    else if (tela === 'recebimento_desconhecido'
      && ficouEstavel('recebimento_desconhecido', normalizarTexto(document.body?.innerText).slice(0, 1000), 7000)) {
      registrar('Tela desconhecida estável por 7 segundos; pulando a nota atual.', 'aviso');
      abortarAutomaticamente(
        'Tela de recebimento desconhecida. Política fixa: pular atual e seguir para a próxima.',
      );
    }
  }

  function monitorar() {
    if (documentoEncerradoParaRobo) return;
    if (!deveExecutarRoboNestaPagina()) return;
    if (monitorOcupado) return;
    monitorOcupado = true;
    try {
      const pagina = paginaAtual();

      if (pagina === 'consulta') {
        monitorarConsulta();
      } else if (pagina !== 'status_recebimento' && ehJanelaDoFluxo()) {
        // A URL deixou de ser autoridade. Dentro da janela da nota,
        // reconhecemos a etapa pelo conteúdo real carregado pela Bluesoft.
        monitorarFluxoRecebimento();
      }

      atualizarPainel();
      atualizarMarcacoesDaGrade();
    } catch (erro) {
      const estado = lerEstado();
      if (estado.executando && !estado.pausado && notaAtual(estado)) {
        pausarAutomacao(
          `Erro interno do robô nesta tela: ${normalizarTexto(erro?.message || erro)} Baixe o HTML antes de retomar.`,
          'erro_interno_robo',
        );
      }
    } finally {
      monitorOcupado = false;
    }
  }

  function baixarHtmlDaTela() {
    const cabecalho = [
      'ROBÔ LANÇADOR DE NOTAS — CAPTURA DE HTML',
      `Gerado em: ${new Date().toISOString()}`,
      `URL: ${location.href}`,
      `Título: ${document.title}`,
      `Página reconhecida: ${paginaAtual()}`,
      '',
      '===== INÍCIO DO HTML =====',
      '',
    ].join('\n');
    const conteudo = `${cabecalho}${document.documentElement.outerHTML}\n\n===== FIM DO HTML =====\n`;
    const arquivo = new Blob([conteudo], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(arquivo);
    const link = document.createElement('a');
    link.href = url;
    link.download = `html-bluesoft-${paginaAtual()}-${Date.now()}.txt`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    registrar(`HTML da página “${paginaAtual()}” baixado para diagnóstico.`, 'info');
  }

  function statusVisual(estado) {
    if (estado.etapa === 'fila_concluida') return { texto: 'Concluído', classe: 'concluido' };
    if (estado.pausado && etapaTecnicaAdiavel(estado.etapa) && podeAdiarFalhaTecnicaPedidos()) return { texto: 'Adiando', classe: 'executando' };
    if (estado.pausado) return { texto: 'Pausado', classe: 'pausado' };
    if (estado.executando) return { texto: 'Executando', classe: 'executando' };
    return { texto: 'Parado', classe: 'parado' };
  }

  function atualizarFiltrosERelatorio() {
    if (!painel) return;
    const estado = lerEstado();
    const filaAtiva = estado.executando && estado.indiceAtual < estado.fila.length;
    const nomes = nomesDisponiveisCompradores();
    const selecao = lerSelecaoCompradores();
    const ignorados = new Set(lerIgnoradosCrf().map(normalizarComparacao));
    const selecionados = new Set(selecao.nomes.map(normalizarComparacao));
    const todos = selecao.modo === 'todos';
    const resumo = painel.querySelector('[data-rln="compradores-resumo"]');
    const textoResumo = todos
      ? `👥 Compradores para lançar — ${nomes.filter(compradorEstaSelecionado).length}/${nomes.length} permitidos`
      : `👥 Compradores para lançar — ${nomes.filter(compradorEstaSelecionado).length} selecionado(s) e permitido(s)`;
    if (resumo && resumo.textContent !== textoResumo) resumo.textContent = textoResumo;
    const listaCompradores = painel.querySelector('[data-rln="compradores-lista"]');
    if (listaCompradores) {
      const html = nomes.map(nome => `<label><input type="checkbox" data-rln-comprador="${escaparHtml(nome)}"
        ${!ignorados.has(normalizarComparacao(nome)) && (todos || selecionados.has(normalizarComparacao(nome))) ? 'checked' : ''} ${filaAtiva || ignorados.has(normalizarComparacao(nome)) ? 'disabled' : ''}>
        <span>${escaparHtml(nome)}${ignorados.has(normalizarComparacao(nome)) ? ' (ignorado)' : ''}</span></label>`).join('')
        || '<small>Abra a consulta com a extensão Comprador ativa para carregar os nomes.</small>';
      if (listaCompradores.dataset.rlnAssinatura !== html) {
        listaCompradores.innerHTML = html;
        listaCompradores.dataset.rlnAssinatura = html;
      }
    }
    const listaIgnorados = painel.querySelector('[data-rln="compradores-ignorados"]');
    if (listaIgnorados) {
      const opcoes = new Map([...nomes,...lerIgnoradosCrf()].map(n => [normalizarComparacao(n),n]));
      const html = [...opcoes.values()].sort((a,b)=>a.localeCompare(b,'pt-BR')).map(n => `<label><input type="checkbox" data-rln-ignorado="${escaparHtml(n)}" ${ignorados.has(normalizarComparacao(n))?'checked':''} ${filaAtiva?'disabled':''}><span>${escaparHtml(n)}</span></label>`).join('');
      if (listaIgnorados.dataset.rlnAssinatura !== html) { listaIgnorados.innerHTML=html; listaIgnorados.dataset.rlnAssinatura=html; }
    }
    for (const chave of ['compradores-todos', 'compradores-nenhum']) {
      const botao = painel.querySelector(`[data-rln="${chave}"]`);
      if (botao) botao.disabled = filaAtiva;
    }

    const registros = registrosDoRelatorio();
    const contador = painel.querySelector('[data-rln="divergencias-total"]');
    if (contador && contador.textContent !== String(registros.length)) contador.textContent = String(registros.length);
    const seletor = painel.querySelector('[data-rln="relatorio-comprador"]');
    if (!seletor) return;
    const nomesRelatorio = nomesDoRelatorio();
    const anterior = seletor.value || '__todos__';
    const htmlOpcoes = '<option value="__todos__">Todos (separados por comprador)</option>'
      + nomesRelatorio.map(nome => `<option value="${escaparHtml(nome)}">${escaparHtml(nome)}</option>`).join('');
    if (seletor.dataset.rlnAssinatura !== htmlOpcoes) {
      seletor.innerHTML = htmlOpcoes;
      seletor.dataset.rlnAssinatura = htmlOpcoes;
      seletor.value = nomesRelatorio.includes(anterior) ? anterior : '__todos__';
    }
    const comprador = seletor.value || '__todos__';
    const itens = registrosDoCompradorRelatorio(comprador);
    const containerItens = painel.querySelector('[data-rln="relatorio-itens"]');
    if (containerItens) {
      const html = itens.map(item => {
        // Havendo dois tipos, o resumo mantém ambos. É possível substituir
        // manualmente por uma categoria única quando necessário.
        const valorSelect = item.tipos.length === 1 ? item.tipos[0] : '';
        const opcoes = `<option value="" disabled ${!valorSelect ? 'selected' : ''}>${escaparHtml(item.tipos.map(x => TIPOS_DIVERGENCIA[x]).join(' / '))}</option>`
          + Object.entries(TIPOS_DIVERGENCIA).map(([tipo, rotulo]) =>
            `<option value="${tipo}" ${tipo === valorSelect ? 'selected' : ''}>${escaparHtml(rotulo)}</option>`).join('');
        return `<div class="rln-relatorio-item"><b>NF ${escaparHtml(crfNumeroRelatorio(item))} · ${escaparHtml(item.comprador || 'sem comprador')}</b>`
          + `<select data-rln-tipo="${escaparHtml(item.nfKey)}">${opcoes}</select>`
          + `<button type="button" title="Retirar somente deste relatório" data-rln-excluir="${escaparHtml(item.nfKey)}">×</button></div>`;
      }).join('') || '<small>Nenhuma divergência deste comprador.</small>';
      if (containerItens.dataset.rlnAssinatura !== html) {
        containerItens.innerHTML = html;
        containerItens.dataset.rlnAssinatura = html;
      }
    }
    const preview = painel.querySelector('[data-rln="relatorio-preview"]');
    const texto = textoRelatorioWhatsApp(comprador);
    if (preview && preview.value !== texto) preview.value = texto;
    const botaoCopiar = painel.querySelector('[data-rln="relatorio-copiar"]');
    const botaoLimpar = painel.querySelector('[data-rln="relatorio-limpar"]');
    if (botaoCopiar) botaoCopiar.disabled = !texto;
    if (botaoLimpar) botaoLimpar.disabled = !registros.length;
  }

  function atualizarPainel(estado = lerEstado()) {
    if (!painel) return;
    const atual = notaAtual(estado);
    const feitas = estado.fila.filter((nota) =>
      [
        'concluida',
        'abortada',
        'ignorada',
        'adiada_tecnica',
        'consultada',
        'nao_encontrada',
        'erro_consulta',
        'nao_confirmada',
      ].includes(nota.status)
    ).length;

    const concluidas =
      estado.fila.filter(
        (nota) => nota.status === 'concluida'
      ).length;

    const abortadas =
      estado.fila.filter(
        (nota) => nota.status === 'abortada'
      ).length;

    const ignoradas =
      estado.fila.filter(
        (nota) => nota.status === 'ignorada'
      ).length;

    const adiadasTecnicas = estado.fila.filter(nota => nota.status === 'adiada_tecnica').length;

    const consultadas =
      estado.fila.filter(
        (nota) => nota.status === 'consultada'
      ).length;

    const naoEncontradas =
      estado.fila.filter(
        (nota) => nota.status === 'nao_encontrada'
      ).length;

    const errosConsulta =
      estado.fila.filter(
        (nota) => nota.status === 'erro_consulta'
      ).length;
    const semConfirmacao = estado.fila.filter((nota) => nota.status === 'nao_confirmada').length;
    const totalVerificadas = totalMemoriasVerificadas();
    const totalVerificadasNf = lerNotasVerificadas().size;
    const totalMemoriaJson = totalVerificadas - totalVerificadasNf;
    const status = statusVisual(estado);
    const definirTexto = (seletor, valor) => {
      const elemento = painel.querySelector(seletor);
      const texto = String(valor ?? '');
      if (elemento && elemento.textContent !== texto) elemento.textContent = texto;
      return elemento;
    };

    definirTexto('[data-rln="status"]', status.texto);
    painel.querySelector('[data-rln="status"]').className = `rln-status ${status.classe}`;
    definirTexto('[data-rln="etapa"]', estado.etapa.replaceAll('_', ' '));
    definirTexto('[data-rln="contador"]', `${feitas}/${estado.fila.length}`);
    definirTexto('[data-rln="nota"]', atual
      ? `${atual.nota || numeroNfDaChaveAcesso(atual.chaveAcesso) || `nfKey ${atual.nfKey}`}`
        + ` · ${atual.comprador || atual.fornecedorOrigem || 'aguardando pesquisa'}`
      : 'Nenhuma nota pendente');
    definirTexto('[data-rln="mensagem"]', estado.mensagem);
    definirTexto(
      '[data-rln="resumo"]',
      estado.modoExecucao === 'consulta'
        ? `Consultadas ${consultadas} · Não encontradas ${naoEncontradas} · Erros ${errosConsulta} · Verificadas ${totalVerificadas}`
        : `OK ${concluidas} · Puladas ${ignoradas + adiadasTecnicas} (téc. ${adiadasTecnicas}) · Abortadas ${abortadas} · Sem confirmação ${semConfirmacao} · Verificadas NF ${totalVerificadasNf} · JSON ${totalMemoriaJson}`
    );

    const botaoPausa = painel.querySelector('[data-rln="pausar"]');
    const textoPausa = estado.pausado ? 'Retomar' : 'Pausar';
    if (botaoPausa.textContent !== textoPausa) botaoPausa.textContent = textoPausa;
    botaoPausa.disabled = !atual
      || estado.etapa === 'fila_concluida';
    const botaoIniciar =
      painel.querySelector('[data-rln="iniciar"]');

    const textoIniciar = estado.modoExecucao === 'consulta' ? 'Iniciar consultas' : 'Iniciar fila';
    if (botaoIniciar.textContent !== textoIniciar) botaoIniciar.textContent = textoIniciar;

    botaoIniciar.disabled =
      paginaAtual() !== 'consulta'
      || !estado.fila.length
      || estado.etapa === 'fila_concluida'
      || (estado.executando && !estado.pausado);
    painel.querySelector('[data-rln="mapear"]').disabled = paginaAtual() !== 'consulta' || (estado.executando && estado.indiceAtual < estado.fila.length);

    const filaAtiva = estado.executando && estado.indiceAtual < estado.fila.length;
    const botaoColarJson = painel.querySelector('[data-rln="colar-json"]');
    const botaoImportarJson = painel.querySelector('[data-rln="importar-json"]');
    const campoJson = painel.querySelector('[data-rln="json-fila"]');
    const modoJson = painel.querySelector('[data-rln="modo-json"]');

    if (botaoColarJson) botaoColarJson.disabled = paginaAtual() !== 'consulta' || filaAtiva;
    if (botaoImportarJson) botaoImportarJson.disabled = paginaAtual() !== 'consulta' || filaAtiva;
    if (campoJson) campoJson.disabled = paginaAtual() !== 'consulta' || filaAtiva;
    if (modoJson) {
      modoJson.disabled = paginaAtual() !== 'consulta' || filaAtiva;

      if (
        estado.modoFila === 'chaves_json' &&
        modoJson.value !== estado.modoExecucao
      ) {
        modoJson.value = estado.modoExecucao;
      }
    }

    const botaoRecuperar = painel.querySelector('[data-rln="recuperar-verificadas"]');
    if (botaoRecuperar) botaoRecuperar.disabled = paginaAtual() !== 'consulta' || filaAtiva;
    const botaoLimparVerificadas = painel.querySelector('[data-rln="limpar-verificadas"]');
    if (botaoLimparVerificadas) {
      botaoLimparVerificadas.disabled = totalVerificadas === 0
        || (estado.executando && estado.indiceAtual < estado.fila.length);
      botaoLimparVerificadas.title = totalVerificadas
        ? `${totalVerificadas} registros de memória (NF/JSON lançamento/JSON consulta), não necessariamente recebimentos`
        : 'Nenhuma nota verificada gravada';
    }
    painel.querySelector('[data-rln="abortar"]').disabled = !atual;
    painel.querySelector('[data-rln="concluir"]').disabled = !atual;
    const ajustes = lerAjustes();
    painel.querySelector('[data-rln="auto-aprovar"]').checked = ajustes.autoAprovacaoDivergencias;
    painel.querySelector('[data-rln="auto-abortar"]').checked = ajustes.autoAbortar;
    painel.querySelector('[data-rln="pedidos-antigos"]').value = ajustes.modoPedidosCRF;
    const pularTecnica = painel.querySelector('[data-rln="pular-tecnica"]');
    pularTecnica.checked = podeAdiarFalhaTecnicaPedidos(ajustes);
    pularTecnica.disabled = !ajustes.autoAbortar;
    pularTecnica.title = ajustes.autoAbortar ? 'Adiar falhas técnicas reconhecidas sem registrar divergência; pausas de segurança permanecem.' : 'AutoAbortar desligado: nenhum adiamento técnico automático.';
    const lista = painel.querySelector('[data-rln="lista"]');
    const htmlLista = estado.fila.map((nota, indice) => {
      const atualClasse = indice === estado.indiceAtual ? ' atual' : '';
      return `<div class="rln-item ${escaparHtml(nota.status)}${atualClasse}">`
        + `<b>${indice + 1}. ${escaparHtml(nota.nota || nota.nfKey)}</b>`
        + `<span>${escaparHtml(nota.comprador || nota.fornecedorOrigem || nota.chaveAcesso || '')}</span>`
        + `<small>${escaparHtml(nota.status.replaceAll('_', ' '))}</small>`
        + '</div>';
    }).join('') || '<div class="rln-vazio">Nenhuma nota mapeada.</div>';
    if (lista.dataset.rlnAssinatura !== htmlLista) { lista.innerHTML = htmlLista; lista.dataset.rlnAssinatura = htmlLista; }

    atualizarFiltrosERelatorio();

    const historico = painel.querySelector('[data-rln="historico"]');
    const htmlHistorico = estado.historico.slice(-6).reverse().map((item) => (
      `<div class="${escaparHtml(item.tipo)}"><time>${escaparHtml(item.hora)}</time><span>${escaparHtml(item.mensagem)}</span></div>`
    )).join('') || '<small>Sem atividade.</small>';
    if (historico.dataset.rlnAssinatura !== htmlHistorico) { historico.innerHTML = htmlHistorico; historico.dataset.rlnAssinatura = htmlHistorico; }
  }

  // Diagnóstico local: mascara chaves de acesso e CPFs/CNPJs em formato numérico.
  // Pode conter nomes/textos operacionais; revise antes de compartilhar.
  // Só copia após clique do operador; não transmite informação alguma.
  async function copiarDiagnosticoDaFila() {
    const estado = lerEstado();
    const linhas = [
      `Robô ${VERSAO} | ${new Date().toISOString()}`,
      `Modo=${estado.modoFila}/${estado.modoExecucao} | etapa=${estado.etapa}`,
      `indice=${estado.indiceAtual + 1}/${estado.fila.length} | pausado=${estado.pausado} | executando=${estado.executando}`,
      `AutoAbortar=${lerAjustes().autoAbortar} | Pular f. téc. (salvo)=${lerAjustes().pularFalhasPesquisaPedidos} | Pular efetivo=${podeAdiarFalhaTecnicaPedidos()}`,
      `Pagina=${paginaAtual()} | Controlador atual=${estado.controladorId === ABA_ID} | Popup rastreado=${!!janelaNota} | Etapa adiável=${etapaTecnicaAdiavel(estado.etapa)}`,
      `Mensagem atual: ${estado.mensagem || ''}`,
      'RESULTADOS DA FILA:',
    ];
    estado.fila.forEach((nota, indice) => {
      if (['abortada', 'nao_confirmada', 'ignorada', 'adiada_tecnica', 'concluida'].includes(nota.status)) {
        linhas.push(`${indice + 1}. nfKey=${somenteNumeros(nota.nfKey) || 'não definido'} | ${nota.status} | ${nota.detalheStatus || ''}`);
      }
    });
    linhas.push('HISTÓRICO RECENTE:');
    estado.historico.slice(-20).forEach(item => linhas.push(`${item.hora} [${item.tipo}] ${item.etapa}: ${item.mensagem}`));
    const diagnostico = linhas.join('\n')
      .replace(/\b\d{44}\b/g, '[CHAVE-OCULTA]')
      .replace(/\b\d{11,14}\b/g, '[DOCUMENTO-OCULTO]');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('API de cópia indisponível');
      await navigator.clipboard.writeText(diagnostico);
      registrar('Diagnóstico copiado para a área de transferência (sem chaves de 44 dígitos).', 'info');
    } catch (erro) {
      alertaDoRobo('Não consegui copiar automaticamente. Use Atividade recente ou o Console. ' + normalizarTexto(erro?.message || erro));
    }
  }

  function montarPainel() {
    if (document.querySelector('#rln-painel')) return;
    // Cada documento abre recolhido, independentemente do estado visual anterior.
    const ajustes = { ...lerAjustes(), minimizado: true };
    const raiz = document.createElement('section');
    raiz.id = 'rln-painel';
    raiz.classList.toggle('minimizado', ajustes.minimizado);
    raiz.innerHTML = `
      <header>
        <div class="rln-titulo">
          <span class="rln-marca">▶</span>
          <div><strong>Robô Lançador</strong><small>Bluesoft · v${VERSAO}</small></div>
        </div>
        <button type="button" data-rln="minimizar" title="${ajustes.minimizado ? 'Expandir' : 'Minimizar'}">${ajustes.minimizado ? '+' : '—'}</button>
      </header>
      <div class="rln-corpo">
        <div class="rln-topo">
          <span data-rln="status" class="rln-status parado">Parado</span>
          <span data-rln="etapa" class="rln-etapa">sem fila</span>
          <b>Fila <span data-rln="contador">0/0</span></b>
        </div>
        <strong class="rln-nota" data-rln="nota">Nenhuma nota pendente</strong>
        <p class="rln-mensagem" data-rln="mensagem">Clique em “Mapear”.</p>
        <details class="rln-compradores">
          <summary data-rln="compradores-resumo">👥 Compradores para lançar — todos</summary>
          <div class="rln-compradores-corpo">
            <small>Escolha os compradores ANTES de mapear ou iniciar. Na fila JSON o filtro é aplicado quando o comprador for identificado. Somente consultar não é filtrado.</small>
            <div class="rln-acoes">
              <button type="button" data-rln="compradores-todos">Selecionar todos</button>
              <button type="button" data-rln="compradores-nenhum">Desmarcar todos</button>
            </div>
            <div class="rln-compradores-lista" data-rln="compradores-lista"></div>
            <details style="margin-top:8px"><summary>Ignorar compradores permanentemente</summary>
              <small>Uma NF mista entra se tiver outro comprador ativo, permitido e selecionado. Todos não desfaz as exclusões.</small>
              <div class="rln-compradores-lista" data-rln="compradores-ignorados"></div>
            </details>
          </div>
        </details>
        <!-- FILA JSON DE CHAVES — CTRL + F: FILA JSON DE CHAVES -->
        <details class="rln-json">
          <summary>📋 Fila JSON de chaves do InfraDesk</summary>
          <div class="rln-json-corpo">
            <div class="rln-modo-json">
              <label for="rln-modo-json">Modo do JSON</label>
              <select id="rln-modo-json" data-rln="modo-json">
                <option value="consulta" selected>🔎 Somente consultar — NÃO lançar</option>
                <option value="lancar">🚚 Consultar e lançar</option>
              </select>
            </div>
            <textarea data-rln="json-fila" spellcheck="false" placeholder="Cole aqui o JSON gerado no InfraDesk..."></textarea>
            <div class="rln-json-acoes">
              <button type="button" data-rln="colar-json">📋 Colar JSON e carregar</button>
              <button type="button" class="primario" data-rln="importar-json">Carregar JSON digitado</button>
            </div>
            <small>Somente consultar: achou a NF → espera 1s → próxima. Não achou → espera no máximo 5s → próxima. Firebase grava em segundo plano; nenhum recebimento é aberto.</small>
          </div>
        </details>

        <div class="rln-opcoes-auto" aria-label="Opções automáticas">
          <label class="rln-opcao-auto" title="AutoAprovar: utiliza as regras da extensão para aprovar divergências">
            <input data-rln="auto-aprovar" type="checkbox" ${ajustes.autoAprovacaoDivergencias ? 'checked' : ''}>
            <span>AutoAprovar</span>
          </label>
          <label class="rln-opcao-auto" title="AutoAbortar: ligado segue para próxima em falhas; desligado pausa na nota e mantém a janela aberta">
            <input data-rln="auto-abortar" type="checkbox" ${ajustes.autoAbortar ? 'checked' : ''}>
            <span>AutoAbortar</span>
          </label>
          <label class="rln-opcao-auto rln-opcao-ordem-pedidos" title="Melhor: cobertura e preço; antigo/novo: ordem cronológica.">
            <span>Pedidos</span><select data-rln="pedidos-antigos"><option value="melhor">Melhor</option><option value="antigo">+ antigo</option><option value="novo">+ novo</option></select>
          </label>
          <label class="rln-opcao-auto rln-opcao-pular-tecnica" title="Adia falhas técnicas reconhecidas (pedidos, extensões, leitura e varredura encerrada), sem divergência nem memória. Só funciona com AutoAbortar ligado. Mantém pausas manuais e de segurança, inclusive operações finais sem confirmação.">
            <input data-rln="pular-tecnica" type="checkbox" ${podeAdiarFalhaTecnicaPedidos(ajustes) ? 'checked' : ''} ${!ajustes.autoAbortar ? 'disabled' : ''}>
            <span>Pular f. téc.</span>
          </label>
        </div>
        <div class="rln-acoes principais">
          <button type="button" data-rln="mapear">Mapear</button>
          <button type="button" class="primario" data-rln="iniciar">Iniciar fila</button>
          <button type="button" data-rln="pausar">Pausar</button>
        </div>
        <div class="rln-acoes">
          <button type="button" class="perigo" data-rln="abortar">Abortar atual → próxima</button>
          <button type="button" class="sucesso" data-rln="concluir">Concluí manualmente → próxima</button>
        </div>
        <div class="rln-acoes secundarias">
          <button type="button" data-rln="html">Baixar HTML desta tela</button>
          <button type="button" data-rln="reiniciar">Limpar controle</button>
          <button type="button" data-rln="limpar-verificadas">Limpar verificadas</button>
          <button type="button" data-rln="diagnostico">Copiar diagnóstico</button>
        </div>
        <details class="rln-relatorio">
          <summary>📲 Divergências para WhatsApp (<span data-rln="divergencias-total">0</span>)</summary>
          <div class="rln-relatorio-corpo">
            <label>Relatório do comprador</label>
            <select data-rln="relatorio-comprador"><option value="__todos__">Todos (separados por comprador)</option></select>
            <small>Os motivos são sugestões. Você pode corrigir o tipo de cada NF antes de enviar.</small>
            <div data-rln="relatorio-itens" class="rln-relatorio-itens"></div>
            <textarea data-rln="relatorio-preview" readonly placeholder="As divergências aparecerão aqui..."></textarea>
            <div class="rln-acoes">
              <button type="button" class="primario" data-rln="relatorio-copiar">Copiar para WhatsApp</button>
              <button type="button" data-rln="recuperar-verificadas" title="Recuperar verificadas de um período pelo relatório, com confirmação">Recuperar verificadas</button>
              <button type="button" data-rln="relatorio-limpar">Limpar relatório</button>
            </div>
          </div>
        </details>
        <div class="rln-resumo" data-rln="resumo">OK 0 · Abortadas 0</div>
        <div class="rln-lista" data-rln="lista"></div>
        <details>
          <summary>Atividade recente</summary>
          <div class="rln-historico" data-rln="historico"></div>
        </details>
      </div>
    `;

    const estilo = document.createElement('style');
    estilo.id = 'rln-estilos';
    estilo.textContent = `
      #rln-painel {
        position: fixed;
        right: ${AJUSTES_VISUAIS_RAPIDOS.distanciaDireita}px;
        bottom: ${AJUSTES_VISUAIS_RAPIDOS.distanciaInferior}px;
        z-index: 2147483646;
        display: flex;
        flex-direction: column;
        width: ${AJUSTES_VISUAIS_RAPIDOS.larguraPainel}px;
        max-width: calc(100vw - 24px);
        max-height: calc(100vh - 96px);
        overflow: hidden;
        border: 1px solid #cad5e2;
        border-radius: 13px;
        background: #f8fafc;
        color: #172331;
        box-shadow: 0 18px 48px rgba(15, 30, 48, .28);
        font: 12px/1.4 Arial, sans-serif;
      }
      #rln-painel * { box-sizing: border-box; }
      #rln-painel > header {
        display: flex;
        flex: 0 0 auto;
        align-items: center;
        justify-content: space-between;
        min-height: 48px;
        padding: 8px 10px;
        background: #17283a;
        color: #fff;
      }
      #rln-painel .rln-titulo { display: flex; align-items: center; gap: 8px; min-width: 0; }
      #rln-painel .rln-titulo strong, #rln-painel .rln-titulo small { display: block; }
      #rln-painel .rln-titulo small { color: #9fb2c7; font-size: 9px; }
      #rln-painel .rln-marca {
        display: grid;
        width: 28px;
        height: 28px;
        place-items: center;
        border-radius: 8px;
        background: #2563eb;
        font-size: 12px;
      }
      #rln-painel button {
        border: 1px solid #cbd5e1;
        border-radius: 7px;
        background: #fff;
        color: #243446;
        padding: 6px 8px;
        font-weight: 700;
        cursor: pointer;
      }
      #rln-painel button:hover { filter: brightness(.97); }
      #rln-painel button:disabled { opacity: .42; cursor: not-allowed; }
      #rln-painel > header button {
        width: 28px;
        height: 28px;
        border: 0;
        background: rgba(255, 255, 255, .13);
        color: #fff;
        padding: 0;
      }
      #rln-painel .rln-corpo { min-height: 0; overflow-y: auto; padding: 10px; }
      #rln-painel .rln-topo { display: flex; align-items: center; gap: 7px; font-size: 9px; }
      #rln-painel .rln-status { padding: 3px 7px; border-radius: 99px; background: #edf1f6; font-weight: 800; text-transform: uppercase; }
      #rln-painel .rln-status.executando { background: #dcfce7; color: #08734f; }
      #rln-painel .rln-status.pausado { background: #fef3c7; color: #895900; }
      #rln-painel .rln-status.concluido { background: #dbeafe; color: #1d4ed8; }
      #rln-painel .rln-etapa { min-width: 0; flex: 1; overflow: hidden; color: #64748b; text-overflow: ellipsis; white-space: nowrap; }
      #rln-painel .rln-nota { display: block; margin-top: 9px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      #rln-painel .rln-mensagem { min-height: 32px; margin: 4px 0 8px; color: #617083; font-size: 10px; }

      /* FILA JSON DE CHAVES — CTRL + F: FILA JSON DE CHAVES */
      #rln-painel .rln-json {
        margin: 0 0 8px;
        border: 1px solid #bfdbfe;
        border-radius: 8px;
        background: #eff6ff;
      }
      #rln-painel .rln-json > summary {
        margin: 0;
        padding: 7px 8px;
        color: #1e4f8f;
        font-size: 10px;
        font-weight: 800;
        cursor: pointer;
      }
      #rln-painel .rln-json-corpo { padding: 0 8px 8px; }
      #rln-painel .rln-modo-json {
        display:grid;
        grid-template-columns:78px 1fr;
        align-items:center;
        gap:7px;
        margin-bottom:7px;
      }
      #rln-painel .rln-modo-json label {
        color:#1e4f8f;
        font-size:9px;
        font-weight:800;
      }
      #rln-painel .rln-modo-json select {
        min-width:0;
        padding:5px 6px;
        border:1px solid #bfdbfe;
        border-radius:6px;
        background:#fff;
        color:#1e3a5f;
        font-size:9px;
        font-weight:700;
      }
      #rln-painel .rln-json textarea {
        width: 100%;
        min-height: 82px;
        max-height: 180px;
        resize: vertical;
        padding: 7px;
        border: 1px solid #cbd5e1;
        border-radius: 7px;
        background: #fff;
        color: #172331;
        font: 9px/1.35 Consolas, monospace;
      }
      #rln-painel .rln-json-acoes { display: flex; gap: 5px; margin-top: 5px; }
      #rln-painel .rln-json-acoes button { flex: 1; padding: 6px 5px; font-size: 9px; }
      #rln-painel .rln-json-corpo > small { display: block; margin-top: 5px; color: #64748b; font-size: 8px; }

      #rln-painel .rln-compradores, #rln-painel .rln-relatorio {
        border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; margin: 7px 0;
      }
      #rln-painel .rln-compradores > summary, #rln-painel .rln-relatorio > summary {
        padding: 7px; color: #1e4f8f; font-weight: 800; font-size: 10px;
      }
      #rln-painel .rln-compradores-corpo, #rln-painel .rln-relatorio-corpo { padding: 0 7px 8px; }
      #rln-painel .rln-compradores-corpo small, #rln-painel .rln-relatorio-corpo small {
        display: block; color: #64748b; font-size: 9px; margin: 3px 0 6px;
      }
      #rln-painel .rln-compradores-lista { max-height: 145px; overflow-y: auto; margin-top: 6px; }
      #rln-painel .rln-compradores-lista label { display: flex; align-items: center; gap: 6px;
        font-size: 10px; padding: 4px 3px; border-bottom: 1px solid #edf1f5; cursor: pointer; }
      #rln-painel .rln-compradores-lista input { margin: 0; }
      #rln-painel .rln-relatorio-corpo > label { display: block; font-size: 10px; font-weight: 700; margin-bottom: 3px; }
      #rln-painel .rln-relatorio select, #rln-painel .rln-relatorio textarea {
        width: 100%; background: #fff; border: 1px solid #cbd5e1; color: #172331;
        border-radius: 6px; padding: 6px; font: 10px/1.35 Arial, sans-serif;
      }
      #rln-painel .rln-relatorio textarea { min-height: 105px; resize: vertical; white-space: pre-wrap; }
      #rln-painel .rln-relatorio-itens { max-height: 155px; overflow-y: auto; }
      #rln-painel .rln-relatorio-item { display: grid; grid-template-columns: 1fr 24px;
        gap: 4px; border-bottom: 1px solid #edf1f5; padding: 4px 0; }
      #rln-painel .rln-relatorio-item b { grid-column: 1 / -1; font-size: 10px; }
      #rln-painel .rln-relatorio-item select { font-size: 9px; }
      #rln-painel .rln-relatorio-item button { font-size: 10px; padding: 0; }
      #rln-painel .rln-opcoes-auto { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 6px; margin: 0 0 7px; }
      #rln-painel .rln-opcao-auto { display: flex; min-width: 0; align-items: center; justify-content: center; gap: 6px; padding: 6px 5px; border: 1px solid #bfdbfe; border-radius: 7px; background: #eff6ff; cursor: pointer; white-space: nowrap; }
      #rln-painel .rln-opcao-pular-tecnica { background: #fff7ed; border-color: #fed7aa; }
      #rln-painel .rln-opcao-pular-tecnica span { color: #9a3412; }
      #rln-painel .rln-opcao-auto input { margin: 0; flex: 0 0 auto; }
      #rln-painel .rln-opcao-auto span { font-size: 10px; font-weight: 800; color: #1e4f8f; }
      #rln-painel .rln-acoes { display: flex; gap: 5px; margin-top: 5px; }
      #rln-painel .rln-acoes button { flex: 1; padding: 6px 5px; font-size: 10px; }
      #rln-painel button.primario { border-color: #2563eb; background: #2563eb; color: #fff; }
      #rln-painel button.perigo { border-color: #fecaca; background: #fff1f2; color: #a51d2d; }
      #rln-painel button.sucesso { border-color: #bbf7d0; background: #f0fdf4; color: #08734f; }
      #rln-painel .secundarias { flex-wrap: wrap; }
      #rln-painel .secundarias button { flex: 1 1 30%; padding: 5px; font-size: 9px; }
      #rln-painel .rln-resumo { margin-top: 7px; color: #64748b; font-size: 9px; }
      #rln-painel .rln-lista { max-height: 116px; overflow-y: auto; margin-top: 5px; border: 1px solid #e2e8f0; border-radius: 7px; background: #fff; }
      #rln-painel .rln-item { display: grid; grid-template-columns: 1fr auto; gap: 1px 7px; padding: 5px 7px; border-bottom: 1px solid #edf1f5; font-size: 9px; }
      #rln-painel .rln-item:last-child { border-bottom: 0; }
      #rln-painel .rln-item b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      #rln-painel .rln-item span { grid-column: 1; color: #64748b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      #rln-painel .rln-item small { grid-column: 2; grid-row: 1 / 3; align-self: center; color: #64748b; }
      #rln-painel .rln-item.atual { background: #eff6ff; box-shadow: inset 3px 0 #2563eb; }
      #rln-painel .rln-item.concluida { background: #f0fdf4; }
      #rln-painel .rln-item.abortada, #rln-painel .rln-item.nao_confirmada { background: #fff1f2; }
      #rln-painel .rln-item.ignorada { background: #f8fafc; }
      #rln-painel .rln-item.adiada_tecnica { background: #fff7ed; }
      #rln-painel .rln-vazio { padding: 7px; color: #64748b; font-size: 9px; }
      #rln-painel details { margin-top: 7px; }
      #rln-painel summary { color: #64748b; font-size: 9px; cursor: pointer; }
      #rln-painel .rln-historico { max-height: 90px; overflow-y: auto; margin-top: 4px; }
      #rln-painel .rln-historico > div { display: grid; grid-template-columns: 52px 1fr; gap: 5px; padding: 3px 0; border-bottom: 1px solid #edf1f5; font-size: 9px; }
      #rln-painel .rln-historico time { color: #94a3b8; }
      #rln-painel .rln-historico .erro span { color: #a51d2d; }
      #rln-painel .rln-historico .sucesso span { color: #08734f; }
      #rln-painel.minimizado {
        right: ${AJUSTES_VISUAIS_RAPIDOS.distanciaDireita}px;
        bottom: ${AJUSTES_VISUAIS_RAPIDOS.distanciaInferior}px;
        width: ${AJUSTES_VISUAIS_RAPIDOS.tamanhoMinimizado}px;
        max-width: ${AJUSTES_VISUAIS_RAPIDOS.tamanhoMinimizado}px;
        height: ${AJUSTES_VISUAIS_RAPIDOS.tamanhoMinimizado}px;
        max-height: ${AJUSTES_VISUAIS_RAPIDOS.tamanhoMinimizado}px;
        border-radius: 999px;
      }
      #rln-painel.minimizado > header { min-height: 0; width: 100%; height: 100%; padding: 0; justify-content: center; background: transparent; }
      #rln-painel.minimizado .rln-titulo, #rln-painel.minimizado .rln-corpo { display: none; }
      #rln-painel.minimizado > header button { width: 100%; height: 100%; border-radius: 999px; background: #2563eb; font-size: 12px; }
      tr.rln-mapeada > td { background: rgba(37, 99, 235, .06) !important; }
      tr.rln-atual > td { background: rgba(245, 158, 11, .12) !important; box-shadow: inset 0 2px #f59e0b, inset 0 -2px #f59e0b; }
      tr.rln-concluida > td { background: rgba(22, 163, 74, .10) !important; }
      tr.rln-abortada > td { background: rgba(220, 38, 38, .09) !important; }
      tr.rln-ignorada > td { background: rgba(100, 116, 139, .07) !important; }
      tr.rln-verificada > td { background: rgba(100, 116, 139, .055) !important; opacity: .78; }
      #rln-painel .rln-item.consultada { border-left:3px solid #16a34a; }
      #rln-painel .rln-item.nao_encontrada { border-left:3px solid #64748b; }
      #rln-painel .rln-item.erro_consulta { border-left:3px solid #dc2626; }
    `;

    document.documentElement.appendChild(estilo);
    document.body.appendChild(raiz);
    painel = raiz;

    raiz.querySelector('[data-rln="minimizar"]').addEventListener('click', (evento) => {
      const minimizado = raiz.classList.toggle('minimizado');
      evento.currentTarget.textContent = minimizado ? '+' : '—';
      evento.currentTarget.title = minimizado ? 'Expandir' : 'Minimizar';
      salvarAjustes({ minimizado });
    });
    raiz.querySelector('[data-rln="compradores-todos"]').addEventListener('click', () => {
      salvarSelecaoCompradores({ modo: 'todos', nomes: [] });
    });
    raiz.querySelector('[data-rln="compradores-nenhum"]').addEventListener('click', () => {
      salvarSelecaoCompradores({ modo: 'selecionados', nomes: [] });
    });
    raiz.querySelector('[data-rln="compradores-lista"]').addEventListener('change', evento => {
      const alvo = evento.target.closest('[data-rln-comprador]');
      if (!alvo) return;
      if (lerEstado().executando && lerEstado().indiceAtual < lerEstado().fila.length) return;
      mudarSelecaoComprador(alvo.getAttribute('data-rln-comprador') || '', alvo.checked);
    });
    raiz.querySelector('[data-rln="compradores-ignorados"]').addEventListener('change', evento => {
      const alvo = evento.target.closest('[data-rln-ignorado]');
      if (!alvo || (lerEstado().executando && lerEstado().indiceAtual < lerEstado().fila.length)) return;
      mudarIgnoradoCrf(alvo.getAttribute('data-rln-ignorado'), alvo.checked);
    });
    raiz.querySelector('[data-rln="relatorio-comprador"]').addEventListener('change', () => atualizarPainel());
    raiz.querySelector('[data-rln="relatorio-itens"]').addEventListener('change', evento => {
      const alvo = evento.target.closest('[data-rln-tipo]');
      if (alvo?.value) alterarTipoDivergencia(alvo.getAttribute('data-rln-tipo'), alvo.value);
    });
    raiz.querySelector('[data-rln="relatorio-itens"]').addEventListener('click', evento => {
      const alvo = evento.target.closest('[data-rln-excluir]');
      if (alvo) excluirDivergencia(alvo.getAttribute('data-rln-excluir'));
    });
    raiz.querySelector('[data-rln="relatorio-copiar"]').addEventListener('click', copiarRelatorioWhatsApp);
    raiz.querySelector('[data-rln="relatorio-limpar"]').addEventListener('click', limparRelatorioDivergencias);
    raiz.querySelector('[data-rln="mapear"]').addEventListener('click', mapearFila);

    raiz.querySelector('[data-rln="modo-json"]').addEventListener('change', (evento) => {
      const estado = lerEstado();

      if (
        estado.executando &&
        estado.indiceAtual < estado.fila.length
      ) {
        evento.target.value = estado.modoExecucao;
        return;
      }

      const modo =
        evento.target.value === 'lancar'
          ? 'lancar'
          : 'consulta';

      if (
        estado.modoFila === 'chaves_json' &&
        estado.fila.length
      ) {
        salvarEstado({
          ...estado,
          modoExecucao: modo,
          mensagem:
            modo === 'consulta'
              ? 'Modo alterado para SOMENTE CONSULTA. Nenhuma NF será aberta.'
              : 'Modo alterado para CONSULTAR E LANÇAR.',
        });
      }
    });

    raiz.querySelector('[data-rln="colar-json"]').addEventListener('click', colarECarregarFilaJson);
    raiz.querySelector('[data-rln="importar-json"]').addEventListener('click', () => {
      carregarFilaJsonDeChaves(raiz.querySelector('[data-rln="json-fila"]')?.value || '');
    });
    raiz.querySelector('[data-rln="iniciar"]').addEventListener('click', iniciarFila);
    raiz.querySelector('[data-rln="pausar"]').addEventListener('click', alternarPausa);
    raiz.querySelector('[data-rln="abortar"]').addEventListener('click', abortarAtualManualmente);
    raiz.querySelector('[data-rln="concluir"]').addEventListener('click', concluirAtualManualmente);
    raiz.querySelector('[data-rln="html"]').addEventListener('click', baixarHtmlDaTela);
    raiz.querySelector('[data-rln="reiniciar"]').addEventListener('click', reiniciarControle);
    raiz.querySelector('[data-rln="limpar-verificadas"]').addEventListener('click', limparNotasVerificadas);
    raiz.querySelector('[data-rln="recuperar-verificadas"]').addEventListener('click', recuperarVerificadasDoRelatorio);
    raiz.querySelector('[data-rln="diagnostico"]').addEventListener('click', copiarDiagnosticoDaFila);
    raiz.querySelector('[data-rln="auto-aprovar"]').addEventListener('change', (evento) => {
      salvarAjustes({ autoAprovacaoDivergencias: evento.target.checked });
      registrar(evento.target.checked
        ? 'AutoAprovar ativado (preferência salva).'
        : 'AutoAprovar desativado (preferência salva).', 'info');
    });
    raiz.querySelector('[data-rln="pedidos-antigos"]').addEventListener('change', (evento) => {
      const modo=evento.target.value;
      salvarAjustes({modoPedidosCRF:modo,priorizarPedidosAntigos:modo!=='novo'});
      registrar(`Pedidos: ${modo} (próxima pesquisa).`,'info');
    });
    raiz.querySelector('[data-rln="pular-tecnica"]').addEventListener('change', (evento) => {
      if (!lerAjustes().autoAbortar) { atualizarPainel(); return; }
      salvarAjustes({ pularFalhasPesquisaPedidos: evento.target.checked });
      registrar(evento.target.checked
        ? 'Pular falha técnica ativado: adia falhas reconhecidas sem divergência nem memória; preferência salva.'
        : 'Pular falha técnica desativado: preserva a pausa para inspeção; preferência salva.', 'info');
      monitorar();
    });
    raiz.querySelector('[data-rln="auto-abortar"]').addEventListener('change', (evento) => {
      salvarAjustes({ autoAbortar: evento.target.checked });
      registrar(evento.target.checked
        ? 'AutoAbortar ativado: erros automáticos podem seguir para a próxima nota; preferência salva.'
        : 'AutoAbortar desativado: erros e falhas técnicas de pedidos pausam a nota e preservam a janela; preferência salva.', 'info');
      atualizarPainel();
      monitorar();
    });
    atualizarPainel();
    atualizarMarcacoesDaGrade();
  }

  // Uma fila pausada pela trava antiga permanece pausada até o usuário clicar em Retomar.
  // A pausa automática por sequência foi REMOVIDA; nenhum contador é reiniciado.
  function normalizarMensagemDePausaLegada() {
    if (paginaAtual() !== 'consulta') return;
    const estado = lerEstado();
    if (!estado.pausado || !/PAUSA DE SEGURANÇA.*(?:três notas|3 falhas|NA ATUALIZAÇÃO)/i.test(estado.mensagem)) return;
    salvarEstado({ ...estado,
      etapa: 'pausa_removida_versao_antiga',
      etapaAntesPausa: 'proxima_nota',
      mensagem: 'A trava de três abortos foi removida na v0.5.11. A fila continua pausada; clique em Retomar quando desejar.',
    });
  }

  function iniciarRobo() {
    // Use Ctrl + F e procure por: INICIAR SOMENTE NA CONSULTA OU JANELA
    if (!deveExecutarRoboNestaPagina()) return;

    instalarInterceptadorDeAlertas();
    memorizarIdentidadeConfirmadaDestaPagina();
    migrarVerificadasDaFilaAtual();
    migrarChavesJsonDaFilaAnterior();
    migrarRelatorioDivergenciasLegado();
    normalizarMensagemDePausaLegada();
    reassumirControleAposRecarregar();
    montarPainel();

    // STATUS MANUAL FIREBASE
    instalarCapturaStatusManualFirebase();

    // Se outra aba acabou de clicar em Salvar, a consulta principal também
    // pode concluir a sincronização pendente.
    const pendenteInicial = lerStatusFirebasePendente();
    if (pendenteInicial) {
      agendarProcessamentoStatusFirebasePendente(
        Math.max(0, pendenteInicial.confirmarDepoisDe - Date.now()) + 50,
      );
    }

    window.addEventListener('storage', (evento) => {
      if ([CHAVE_ESTADO, CHAVE_AJUSTES, CHAVE_VERIFICADAS, CHAVE_JSON_CONSULTADAS, CHAVE_JSON_LANCADAS,
        CHAVE_CATALOGO_COMPRADORES, CHAVE_SELECAO_COMPRADORES, CHAVE_IGNORADOS_COMPRADORES, CHAVE_SETORES_CRF, CHAVE_RELATORIO_DIVERGENCIAS].includes(evento.key)) {
        atualizarPainel();
        atualizarMarcacoesDaGrade();
        if (evento.key === CHAVE_ESTADO || evento.key === CHAVE_AJUSTES) window.setTimeout(monitorar, 80);
      }

      if (evento.key === CHAVE_STATUS_FIREBASE_PENDENTE && evento.newValue) {
        const pendente = lerStatusFirebasePendente();
        if (pendente) {
          agendarProcessamentoStatusFirebasePendente(
            Math.max(0, pendente.confirmarDepoisDe - Date.now()) + 50,
          );
        }
      }
    });

    const observador = new MutationObserver((mudancas) => {
      const houveMudancaForaDoPainel = mudancas.some((mudanca) => {
        const alvo = mudanca.target instanceof Element
          ? mudanca.target
          : mudanca.target?.parentElement;
        return !painel || (alvo !== painel && !painel.contains(alvo));
      });
      if (!houveMudancaForaDoPainel) return;

      atualizarMarcacoesDaGrade();
      if (paginaAtual() === 'status_recebimento' || ehJanelaDoFluxo()) {
        window.setTimeout(monitorar, 150);
      }
    });
    observador.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-cln-comprador-renderizado'],
    });

    window.setInterval(monitorar, INTERVALO_MONITOR);
    window.setTimeout(monitorar, 250);
  }

  if (deveExecutarRoboNestaPagina()) {
    instalarInterceptadorDeAlertas();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciarRobo, { once: true });
  } else {
    iniciarRobo();
  }
})();
