// pocketbase/hooks/pcp_leitura90.js — SPEC-3-001 CA-3-03
// Leitura dos 90 dias no Omie: vendas, produção e compras a receber. SÓ LEITURA.
// Parâmetros e campos pela descrição oficial dos serviços (pedido, op e pedidocompra) e pelos
// contratos da fase 2. Compras: só pedidos em aberto (o filtro oficial exclui recebidos,
// cancelados e encerrados). A primeira chamada de cada leitura traz UMA página (conferência do formato);
// as seguintes trazem até 5, com pausa entre elas. Guarda a página em que parou. O lote novo só
// vale quando a última página foi lida. Bloqueio (HTTP 425, "consumo redundante" ou
// MISUSE_API_PROCESS) guarda a hora por 12 h; outra falha para e exige 60 s antes de repetir.
// Guarda só o que o cálculo usa: nada de cliente, fornecedor ou valor.
// Leitura 4 (SPEC-3-004 e 3-006), 'pedidos_compra': pedidos de compra com preço e fornecedor, sem os
// cancelados. Só quando a leitura termina, preenche o histórico de preços e as entregas.
routerAdd(
  'POST',
  '/backend/v1/pcp/leitura90',
  (e) => {
    const GUARDA_MS = 12 * 60 * 60 * 1000
    const ESPERA_MS = 60 * 1000
    const TRAVA_MS = 3 * 60 * 1000
    const auth = e.auth
    if (!auth) return e.unauthorizedError('Sessão ausente ou expirada.')
    let perfil = null
    try {
      perfil = $app.findFirstRecordByFilter('pcp_perfis', 'usuario = {:u}', { u: auth.id })
    } catch (_) {}
    if (!perfil || !perfil.getBool('ativo') || !perfil.getBool('pode_atualizar_fontes')) {
      return e.forbiddenError('sem_permissao_tecnica')
    }
    const recurso = String(e.requestInfo().body.recurso || '')
    const RECURSOS = {
      vendas_90d: {
        url: 'https://app.omie.com.br/api/v1/produtos/pedido/',
        call: 'ListarPedidos',
        lista: 'pedido_venda_produto',
        totalPaginas: 'total_de_paginas',
      },
      producao_90d: {
        url: 'https://app.omie.com.br/api/v1/produtos/op/',
        call: 'ListarOrdemProducao',
        lista: 'cadastros',
        totalPaginas: 'total_de_paginas',
      },
      pedidos_compra: {
        url: 'https://app.omie.com.br/api/v1/produtos/pedidocompra/',
        call: 'PesquisarPedCompra',
        lista: 'pedidos_pesquisa',
        totalPaginas: 'nTotalPaginas',
      },
      // Leitura 3 (SPEC-3-003): mesmo cadastro de clientes do Omie, só quem tem a marca Fornecedor.
      fornecedores: {
        url: 'https://app.omie.com.br/api/v1/geral/clientes/',
        call: 'ListarClientes',
        lista: 'clientes_cadastro',
        totalPaginas: 'total_de_paginas',
      },
      // Leitura 6 (SPEC-3-008): clientes com CNPJ; pessoa física não é guardada.
      clientes: {
        url: 'https://app.omie.com.br/api/v1/geral/clientes/',
        call: 'ListarClientes',
        lista: 'clientes_cadastro',
        totalPaginas: 'total_de_paginas',
      },
      compras_receber: {
        url: 'https://app.omie.com.br/api/v1/produtos/pedidocompra/',
        call: 'PesquisarPedCompra',
        lista: 'pedidos_pesquisa',
        totalPaginas: 'nTotalPaginas',
      },
    }
    const cfg = RECURSOS[recurso]
    if (!cfg) return e.badRequestError('recurso_desconhecido')

    const appKey = $secrets.get('OMIE_APP_KEY')
    const appSecret = $secrets.get('OMIE_APP_SECRET')
    if (!appKey || !appSecret) return e.badRequestError('credencial_ausente')

    let fonte = null
    try {
      fonte = $app.findFirstRecordByFilter(
        'pcp_fontes',
        "fonte = 'omie' && recurso = {:r} && aplicativo_ref = 'app1'",
        { r: recurso },
      )
    } catch (_) {}
    if (!fonte) {
      fonte = new Record($app.findCollectionByNameOrId('pcp_fontes'))
      fonte.set('fonte', 'omie')
      fonte.set('recurso', recurso)
      fonte.set('aplicativo_ref', 'app1')
      fonte.set('geracao', 0)
      fonte.set('estado_tecnico', 'nunca_executado')
      $app.save(fonte)
    }
    if (fonte.getString('estado_tecnico') === 'bloqueado_omie') {
      const ult = Date.parse(fonte.getString('ultima_tentativa'))
      if (ult && Date.now() < ult + GUARDA_MS) {
        return e.json(200, {
          ok: true,
          parou: 'aguardando_guarda',
          proxima_tentativa: new Date(ult + GUARDA_MS).toISOString(),
        })
      }
    }

    // Uma leitura dos 90 dias por vez, de qualquer tipo.
    let travaId = ''
    let ocupada = false
    $app.runInTransaction((tx) => {
      let trava = null
      try {
        trava = tx.findFirstRecordByFilter(
          'pcp_execucoes',
          "fonte = 'omie' && recurso = 'leitura90_trava'",
          {},
        )
      } catch (_) {}
      if (trava) {
        const tomada = Date.parse(trava.getString('cursor'))
        if (
          trava.getString('estado') === 'em_andamento' &&
          tomada &&
          Date.now() - tomada < TRAVA_MS
        ) {
          ocupada = true
          return
        }
      } else {
        trava = new Record(tx.findCollectionByNameOrId('pcp_execucoes'))
        trava.set('fonte', 'omie')
        trava.set('aplicativo_ref', 'app1')
        trava.set('recurso', 'leitura90_trava')
      }
      trava.set('estado', 'em_andamento')
      trava.set('cursor', new Date().toISOString())
      tx.save(trava)
      travaId = trava.id
    })
    if (ocupada) return e.json(409, { ok: false, erro: 'sincronizacao_em_andamento' })

    try {
      let exec = null
      try {
        exec = $app.findFirstRecordByFilter(
          'pcp_execucoes',
          "fonte = 'omie' && recurso = {:r} && estado = 'em_andamento'",
          { r: 'leitura90_' + recurso },
        )
      } catch (_) {}
      let lote = null
      if (!exec) {
        // Janela de 90 datas, contando hoje (horário de Brasília). Fica presa à leitura.
        const hoje = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10)
        const de = new Date(Date.parse(hoje + 'T00:00:00Z') - 89 * 86400000)
          .toISOString()
          .slice(0, 10)
        let periodo = de + '|' + hoje
        // Vendas guardadas sem CFOP são relidas no MESMO período, para a conferência continuar valendo.
        if (recurso === 'vendas_90d' && fonte.getString('lote_ativo')) {
          try {
            const um = $app.findFirstRecordByFilter('pcp_dados', 'lote = {:l}', {
              l: fonte.getString('lote_ativo'),
            })
            if (um.getString('conteudo').indexOf('com_cfop') === -1) {
              const lt = $app.findRecordById('pcp_lotes', fonte.getString('lote_ativo'))
              const antes = $app
                .findRecordById('pcp_execucoes', lt.getString('execucao'))
                .getString('cursor')
              if (antes.indexOf('|') > 0) periodo = antes
            }
          } catch (_) {}
        }
        $app.runInTransaction((tx) => {
          const nova = new Record(tx.findCollectionByNameOrId('pcp_execucoes'))
          nova.set('fonte', 'omie')
          nova.set('aplicativo_ref', 'app1')
          nova.set('recurso', 'leitura90_' + recurso)
          nova.set('estado', 'em_andamento')
          nova.set('pagina', 0)
          nova.set('cursor', periodo)
          tx.save(nova)
          const novoLote = new Record(tx.findCollectionByNameOrId('pcp_lotes'))
          novoLote.set('fonte', 'omie')
          novoLote.set('recurso', recurso)
          novoLote.set('aplicativo_ref', 'app1')
          novoLote.set('estado', 'staging')
          novoLote.set('execucao', nova.id)
          tx.save(novoLote)
          exec = nova
          lote = novoLote
        })
      } else {
        lote = $app.findFirstRecordByFilter('pcp_lotes', 'execucao = {:e}', { e: exec.id })
      }
      const janela = exec.getString('cursor').split('|')
      const de = janela[0]
      const ate = janela[1]
      const br = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4)
      const iso = (v) => {
        const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(v || '').trim())
        return m ? m[3] + '-' + m[2] + '-' + m[1] : null
      }
      let pagina = Number(exec.get('pagina') || 0)

      const codErro = exec.getString('erro_codigo')
      if (codErro === 'erro_leitura') {
        const quando = Date.parse(exec.getString('erro_mensagem').split('repetir_apos:')[1] || '')
        if (quando && Date.now() < quando) {
          return e.json(200, {
            ok: true,
            parou: 'aguardando_repeticao',
            pagina: pagina,
            proxima_tentativa: new Date(quando).toISOString(),
          })
        }
      }

      const parametros = (n) => {
        if (recurso === 'fornecedores') {
          return {
            pagina: n,
            registros_por_pagina: 50,
            apenas_importado_api: 'N',
            clientesFiltro: { tags: [{ tag: 'Fornecedor' }] },
          }
        }
        if (recurso === 'clientes') {
          return { pagina: n, registros_por_pagina: 50, apenas_importado_api: 'N' }
        }
        if (recurso === 'vendas_90d') {
          return {
            pagina: n,
            registros_por_pagina: 100,
            apenas_importado_api: 'N',
            data_faturamento_de: br(de),
            data_faturamento_ate: br(ate),
          }
        }
        if (recurso === 'producao_90d') {
          return { pagina: n, registros_por_pagina: 50, apenas_importado_api: 'N' }
        }
        // compras a receber: só em aberto; histórico: também recebidos e encerrados
        const todos = recurso === 'pedidos_compra' ? 'T' : 'F'
        return {
          nPagina: n,
          nRegsPorPagina: 50,
          lApenasImportadoApi: 'N',
          lExibirPedidosPendentes: 'T',
          lExibirPedidosFaturados: 'T',
          lExibirPedidosRecebidos: todos,
          lExibirPedidosCancelados: 'F',
          lExibirPedidosEncerrados: todos,
          lExibirPedidosRecParciais: 'T',
          lExibirPedidosFatParciais: 'T',
        }
      }
      const tx0 = (v) => (v === null || v === undefined ? '' : String(v))
      const num = (v) => (v === null || v === undefined || v === '' ? null : v)

      // Reduz o documento do Omie ao que o cálculo usa e conta as linhas sem algum campo.
      const reduzir = (d) => {
        let id = ''
        let dados = null
        let linhas = 0
        let incompletas = 0
        if (recurso === 'clientes') {
          id = tx0(d.codigo_cliente_omie)
          const doc = tx0(d.cnpj_cpf)
          // só empresa (CNPJ de 14 dígitos): nada de CPF, contato, endereço ou banco
          if (doc.replace(/\D/g, '').length !== 14) return { id: id, fora: true }
          linhas = 1
          if (!d.razao_social) incompletas = 1
          dados = {
            codigo: id,
            razao_social: tx0(d.razao_social),
            nome_fantasia: tx0(d.nome_fantasia),
            cnpj: doc,
            ativo: tx0(d.inativo).toUpperCase() !== 'S',
            fornecedor: (d.tags || []).some(
              (t) => tx0((t || {}).tag).toLowerCase() === 'fornecedor',
            ),
          }
        } else if (recurso === 'fornecedores') {
          id = tx0(d.codigo_cliente_omie)
          const marcado = (d.tags || []).some(
            (t) => tx0((t || {}).tag).toLowerCase() === 'fornecedor',
          )
          // sem a marca não é guardado: o mesmo cadastro tem os clientes
          if (!marcado) return { id: id, fora: true }
          linhas = 1
          if (!d.razao_social) incompletas = 1
          const doc = tx0(d.cnpj_cpf)
          // só o necessário: nada de contato, endereço ou banco; documento só de empresa (14 dígitos)
          dados = {
            codigo: id,
            razao_social: tx0(d.razao_social),
            nome_fantasia: tx0(d.nome_fantasia),
            cnpj: doc.replace(/\D/g, '').length === 14 ? doc : '',
            ativo: tx0(d.inativo).toUpperCase() !== 'S',
          }
        } else if (recurso === 'vendas_90d') {
          const info = d.infoCadastro || {}
          id = tx0((d.cabecalho || {}).codigo_pedido)
          const det = (d.det || []).map((x) => {
            const p = x.produto || {}
            const ide = x.ide || {}
            linhas += 1
            if (
              !(ide.codigo_item_integracao || ide.codigo_item) ||
              !p.codigo_produto ||
              num(p.quantidade) === null
            )
              incompletas += 1
            return {
              ide: {
                codigo_item_integracao: tx0(ide.codigo_item_integracao),
                codigo_item: tx0(ide.codigo_item),
              },
              produto: {
                codigo_produto: tx0(p.codigo_produto),
                quantidade: num(p.quantidade),
                unidade: tx0(p.unidade),
                cfop: tx0(p.cfop),
              },
            }
          })
          dados = {
            com_cfop: true,
            cabecalho: { codigo_pedido: id },
            infoCadastro: {
              faturado: tx0(info.faturado),
              autorizado: tx0(info.autorizado),
              cancelado: tx0(info.cancelado),
              denegado: tx0(info.denegado),
              devolvido: tx0(info.devolvido),
              devolvido_parcial: tx0(info.devolvido_parcial),
              dFat: tx0(info.dFat),
            },
            det: det,
          }
        } else if (recurso === 'producao_90d') {
          const i = d.identificacao || {}
          const o = d.outrasInf || {}
          id = tx0(i.nCodOP)
          linhas = 1
          if (!i.nCodProduto || num(i.nQtde) === null) incompletas = 1
          const concluida = tx0(o.cConcluida).toUpperCase() === 'S'
          const quando = iso(o.dConclusao)
          // concluída antes da janela não entra; sem data fica, para aparecer como pendente
          if (concluida && quando && quando < de) return { id: id, fora: true }
          dados = {
            identificacao: {
              nCodOP: id,
              nCodProduto: tx0(i.nCodProduto),
              nQtde: num(i.nQtde),
              dDtPrevisao: tx0(i.dDtPrevisao),
            },
            outrasInf: { cConcluida: tx0(o.cConcluida), dConclusao: tx0(o.dConclusao) },
            infAdicionais: { cEtapa: tx0((d.infAdicionais || {}).cEtapa) },
          }
        } else if (recurso === 'pedidos_compra') {
          const c = d.cabecalho_consulta || {}
          id = tx0(c.nCodPed)
          const itens = (d.produtos_consulta || []).map((x) => {
            linhas += 1
            if (
              !x.nCodItem ||
              !x.nCodProd ||
              num(x.nQtde) === null ||
              num(x.nQtdeRec) === null ||
              (num(x.nValUnit) === null && num(x.nValTot) === null)
            )
              incompletas += 1
            return {
              nCodItem: tx0(x.nCodItem),
              nCodProd: tx0(x.nCodProd),
              cProduto: tx0(x.cProduto),
              cUnidade: tx0(x.cUnidade),
              nQtde: num(x.nQtde),
              nQtdeRec: num(x.nQtdeRec),
              nValUnit: num(x.nValUnit),
              nValTot: num(x.nValTot),
            }
          })
          dados = {
            nCodPed: id,
            cNumero: tx0(c.cNumero),
            nCodFor: tx0(c.nCodFor),
            dIncData: tx0(c.dIncData),
            dDtPrevisao: tx0(c.dDtPrevisao),
            cEtapa: tx0(c.cEtapa),
            itens: itens,
          }
        } else {
          const c = d.cabecalho_consulta || {}
          id = tx0(c.nCodPed)
          const itens = (d.produtos_consulta || []).map((x) => {
            linhas += 1
            if (!x.nCodItem || !x.nCodProd || num(x.nQtde) === null || num(x.nQtdeRec) === null)
              incompletas += 1
            return {
              nCodItem: tx0(x.nCodItem),
              nCodProd: tx0(x.nCodProd),
              cUnidade: tx0(x.cUnidade),
              nQtde: num(x.nQtde),
              nQtdeRec: num(x.nQtdeRec),
            }
          })
          dados = {
            // lido só com os pedidos em aberto (sem recebidos, cancelados e encerrados)
            somente_abertos: true,
            cabecalho_consulta: {
              nCodPed: id,
              cEtapa: tx0(c.cEtapa),
              dDtPrevisao: tx0(c.dDtPrevisao),
            },
            produtos_consulta: itens,
          }
        }
        return { id: id, dados: dados, linhas: linhas, incompletas: incompletas }
      }

      // Primeira chamada: uma página só. Depois, até 5 páginas diferentes.
      const quantas = pagina === 0 ? 1 : 5
      let lidas = 0
      let documentos = 0
      let linhas = 0
      let incompletas = 0
      let foraDaJanela = 0
      let totalPaginas = 0
      let parou = 'fim_do_sublote'
      let proxima = ''
      let falhaNaLeitura = null
      while (lidas < quantas) {
        if (lidas > 0) sleep(1000)
        const n = pagina + 1
        let res = null
        try {
          const corpo = { call: cfg.call, app_key: appKey, app_secret: appSecret }
          corpo.param = [parametros(n)]
          res = $http.send({
            url: cfg.url,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(corpo),
            timeout: 30,
          })
        } catch (_) {
          res = null
        }
        const status = res ? res.statusCode : 0
        const texto = String((res && res.json && res.json.faultstring) || '')
          .split(appKey)
          .join('***')
          .split(appSecret)
          .join('***')
          .slice(0, 200)
        const falha = texto.toLowerCase()
        if (
          status === 425 ||
          falha.indexOf('consumo redundante') >= 0 ||
          falha.indexOf('misuse_api_process') >= 0
        ) {
          proxima = new Date(Date.now() + GUARDA_MS).toISOString()
          exec.set('erro_codigo', 'bloqueado_omie')
          exec.set('erro_mensagem', 'proxima:' + proxima)
          $app.save(exec)
          fonte.set('estado_tecnico', 'bloqueado_omie')
          fonte.set('ultima_tentativa', new Date().toISOString())
          $app.save(fonte)
          parou = 'bloqueio_omie'
          break
        }
        const lista = res && res.json ? res.json[cfg.lista] : null
        if (status < 200 || status >= 300 || !Array.isArray(lista)) {
          proxima = new Date(Date.now() + ESPERA_MS).toISOString()
          exec.set('erro_codigo', 'erro_leitura')
          exec.set(
            'erro_mensagem',
            'http_' + status + ' na pagina ' + n + '; repetir_apos:' + proxima,
          )
          $app.save(exec)
          parou = 'erro'
          falhaNaLeitura = { pagina: n, motivo: 'http_' + status, texto: texto }
          break
        }
        totalPaginas = Number(res.json[cfg.totalPaginas] || 0)
        $app.runInTransaction((tx) => {
          for (const doc of lista) {
            const r = reduzir(doc)
            if (r.fora) {
              foraDaJanela += 1
              continue
            }
            if (!r.id) {
              incompletas += 1
              continue
            }
            const chave = 'omie:' + recurso + ':app1:' + r.id
            let rec = null
            try {
              rec = tx.findFirstRecordByFilter('pcp_dados', 'lote = {:l} && chave_origem = {:k}', {
                l: lote.id,
                k: chave,
              })
            } catch (_) {}
            if (!rec) {
              rec = new Record(tx.findCollectionByNameOrId('pcp_dados'))
              rec.set('lote', lote.id)
              rec.set('chave_origem', chave)
            }
            rec.set('conteudo', JSON.stringify(r.dados))
            tx.save(rec)
            documentos += 1
            linhas += r.linhas
            incompletas += r.incompletas
          }
          exec.set('pagina', n)
          exec.set('erro_codigo', '')
          exec.set('erro_mensagem', '')
          tx.save(exec)
        })
        pagina = n
        lidas += 1
        // sem o total de páginas, não se declara o fim: para e mostra o que veio
        if (!(totalPaginas > 0)) {
          parou = 'sem_total_de_paginas'
          break
        }
        if (pagina >= totalPaginas) {
          parou = 'fim_da_lista'
          break
        }
      }

      if (parou === 'fim_da_lista') {
        $app.runInTransaction((tx) => {
          let anterior = null
          try {
            anterior = tx.findFirstRecordByFilter(
              'pcp_lotes',
              "fonte = 'omie' && recurso = {:r} && estado = 'completo'",
              { r: recurso },
            )
          } catch (_) {}
          if (anterior && anterior.id !== lote.id) {
            anterior.set('estado', 'substituido')
            tx.save(anterior)
          }
          const doLote = tx.findRecordsByFilter('pcp_dados', 'lote = {:l}', '', 20000, 0, {
            l: lote.id,
          })
          if (recurso === 'pedidos_compra') {
            // fornecedor pelo nome do cadastro lido; produto pelo código do catálogo
            const doLoteAtivo = (r) => {
              let f = null
              try {
                f = tx.findFirstRecordByFilter(
                  'pcp_fontes',
                  "fonte = 'omie' && recurso = {:r} && aplicativo_ref = 'app1'",
                  { r: r },
                )
              } catch (_) {}
              if (!f || !f.getString('lote_ativo')) return []
              return tx
                .findRecordsByFilter('pcp_dados', 'lote = {:l}', '', 20000, 0, {
                  l: f.getString('lote_ativo'),
                })
                .map((x) => JSON.parse(x.getString('conteudo')))
            }
            const nomes = {}
            for (const f of doLoteAtivo('fornecedores')) nomes[f.codigo] = f.razao_social
            const codigos = {}
            for (const p of doLoteAtivo('produtos')) codigos[p.produto_id] = p.codigo
            const existentes = (colecao) => {
              const m = {}
              for (const r of tx.findRecordsByFilter(colecao, "aplicativo = 'app1'", '', 50000, 0))
                m[r.getString('pedido_id') + '|' + r.getString('linha_id')] = r
              return m
            }
            const precos = existentes('pcp_precos_compra')
            const entregas = existentes('pcp_entregas_compra')
            const colPrecos = tx.findCollectionByNameOrId('pcp_precos_compra')
            const colEntregas = tx.findCollectionByNameOrId('pcp_entregas_compra')
            const agora = new Date().toISOString()
            for (const d of doLote) {
              const c = JSON.parse(d.getString('conteudo'))
              for (const it of c.itens) {
                if (!it.nCodItem) continue
                const chave = c.nCodPed + '|' + it.nCodItem
                const produtoId = codigos[it.nCodProd] || it.cProduto || it.nCodProd
                if (!produtoId) continue
                const base = (rec) => {
                  rec.set('aplicativo', 'app1')
                  rec.set('pedido_id', c.nCodPed)
                  rec.set('linha_id', it.nCodItem)
                  rec.set('produto_id', produtoId)
                  rec.set('fornecedor', nomes[c.nCodFor] || '')
                  rec.set('cancelado', false)
                }
                // a classificação feita por Compras não é tocada
                const p = precos[chave] || new Record(colPrecos)
                base(p)
                p.set('unidade_compra', it.cUnidade)
                p.set('quantidade', it.nQtde)
                p.set('preco_unitario', it.nValUnit)
                p.set('valor_total', it.nValTot)
                p.set('data', iso(c.dIncData) || '')
                p.set('origem', 'omie')
                tx.save(p)
                if (it.nQtde === null || it.nQtdeRec === null) continue
                const e2 = entregas[chave] || new Record(colEntregas)
                base(e2)
                e2.set('numero', c.cNumero)
                e2.set('unidade', it.cUnidade)
                e2.set('quantidade_pedida', it.nQtde)
                e2.set('quantidade_recebida', it.nQtdeRec)
                e2.set('data_prevista', iso(c.dDtPrevisao) || '')
                e2.set('etapa', c.cEtapa)
                e2.set('lido_em', agora)
                tx.save(e2)
              }
            }
          }
          lote.set('estado', 'completo')
          lote.set('total_itens', doLote.length)
          lote.set('concluido_em', new Date().toISOString())
          tx.save(lote)
          fonte.set('lote_ativo', lote.id)
          fonte.set('ultimo_sucesso', new Date().toISOString())
          fonte.set('estado_tecnico', 'ok')
          tx.save(fonte)
          exec.set('estado', 'concluida')
          exec.set('fim', new Date().toISOString())
          tx.save(exec)
        })
      }

      return e.json(200, {
        ok: true,
        parou: parou,
        de: de,
        ate: ate,
        pagina: pagina,
        total_paginas: totalPaginas,
        documentos: documentos,
        linhas: linhas,
        incompletas: incompletas,
        fora_da_janela: foraDaJanela,
        proxima_tentativa: proxima || null,
        falha: falhaNaLeitura,
      })
    } finally {
      try {
        const t = $app.findRecordById('pcp_execucoes', travaId)
        t.set('estado', 'concluida')
        $app.save(t)
      } catch (_) {}
    }
  },
  $apis.requireAuth(),
)
