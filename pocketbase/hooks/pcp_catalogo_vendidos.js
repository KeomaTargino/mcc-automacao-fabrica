// pocketbase/hooks/pcp_catalogo_vendidos.js — SPEC-3-001 CA-3-01 (04/12/2026)
// Produtos que venderam nos 90 dias e não estão no catálogo (a lista da leitura do catálogo vem da
// posição de estoque e não os traz). Consulta cada um pelo id do Omie (ConsultarProduto) e
// ACRESCENTA ao catálogo em uso; nada é alterado nem apagado. Mesma trava e mesma guarda de
// bloqueio da leitura do catálogo. Id sem cadastro não é consultado de novo; depois de erro,
// espera 60 s. No máximo 20 por clique. Só leitura: nada é gravado no Omie.
routerAdd(
  'POST',
  '/backend/v1/pcp/catalogo/vendidos',
  (e) => {
    const GUARDA_MS = 12 * 60 * 60 * 1000
    const ESPERA_MS = 60 * 1000
    const TRAVA_MS = 2 * 60 * 1000
    const MAXIMO = 20
    const auth = e.auth
    if (!auth) return e.unauthorizedError('Sessão ausente ou expirada.')
    let perfil = null
    try {
      perfil = $app.findFirstRecordByFilter('pcp_perfis', 'usuario = {:u}', { u: auth.id })
    } catch (_) {}
    if (!perfil || !perfil.getBool('ativo') || !perfil.getBool('pode_atualizar_fontes')) {
      return e.forbiddenError('sem_permissao_tecnica')
    }
    const appKey = $secrets.get('OMIE_APP_KEY')
    const appSecret = $secrets.get('OMIE_APP_SECRET')
    if (!appKey || !appSecret) return e.badRequestError('credencial_ausente')

    const fonteDe = (recurso) => {
      try {
        return $app.findFirstRecordByFilter(
          'pcp_fontes',
          "fonte = 'omie' && recurso = {:r} && aplicativo_ref = 'app1'",
          { r: recurso },
        )
      } catch (_) {
        return null
      }
    }
    const fonte = fonteDe('produtos')
    if (!fonte || !fonte.getString('lote_ativo'))
      return e.badRequestError('catalogo_sem_lote_ativo')
    const vendas = fonteDe('vendas_90d')
    if (!vendas || !vendas.getString('lote_ativo')) return e.badRequestError('vendas_sem_leitura')

    // Guarda do bloqueio: vale o bloqueio visto por qualquer leitura do Omie.
    const bloqueadas = $app.findRecordsByFilter(
      'pcp_fontes',
      "fonte = 'omie' && estado_tecnico = 'bloqueado_omie'",
      '',
      50,
      0,
    )
    for (const f of bloqueadas) {
      const ult = Date.parse(f.getString('ultima_tentativa'))
      if (ult && Date.now() < ult + GUARDA_MS) {
        return e.json(200, {
          parou: 'aguardando_guarda',
          proxima_tentativa: new Date(ult + GUARDA_MS).toISOString(),
        })
      }
    }

    let travaId = ''
    let ocupada = false
    $app.runInTransaction((tx) => {
      let trava = null
      try {
        trava = tx.findFirstRecordByFilter(
          'pcp_execucoes',
          "fonte = 'omie' && recurso = 'produtos_dirigido_trava'",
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
        trava.set('recurso', 'produtos_dirigido_trava')
      }
      trava.set('estado', 'em_andamento')
      trava.set('cursor', new Date().toISOString())
      tx.save(trava)
      travaId = trava.id
    })
    if (ocupada) return e.json(409, { erro: 'sincronizacao_em_andamento' })

    try {
      let memoria = null
      try {
        memoria = $app.findFirstRecordByFilter(
          'pcp_execucoes',
          "fonte = 'omie' && recurso = 'produtos_vendidos'",
          {},
        )
      } catch (_) {}
      if (!memoria) {
        memoria = new Record($app.findCollectionByNameOrId('pcp_execucoes'))
        memoria.set('fonte', 'omie')
        memoria.set('aplicativo_ref', 'app1')
        memoria.set('recurso', 'produtos_vendidos')
        memoria.set('estado', 'concluida')
      }
      let estado = { sem: [], repetir: '' }
      try {
        estado = JSON.parse(memoria.getString('cursor')) || estado
      } catch (_) {}
      if (estado.repetir && Date.now() < Date.parse(estado.repetir)) {
        return e.json(200, { parou: 'aguardando_repeticao', proxima_tentativa: estado.repetir })
      }

      const loteId = fonte.getString('lote_ativo')
      const doLote = (id) =>
        $app.findRecordsByFilter('pcp_dados', 'lote = {:l}', '', 20000, 0, { l: id })
      const ler = (r) => {
        try {
          return JSON.parse(r.getString('conteudo'))
        } catch (_) {
          return {}
        }
      }
      const noCatalogo = {}
      const codigos = {}
      for (const r of doLote(loteId)) {
        const p = ler(r)
        noCatalogo[String(p.produto_id)] = true
        codigos[String(p.codigo)] = true
      }
      // Vendidos que entram no total: faturado ou autorizado, sem cancelamento nem devolução.
      const faltam = {}
      for (const r of doLote(vendas.getString('lote_ativo'))) {
        const p = ler(r)
        const info = p.infoCadastro || {}
        const sim = (k) => String(info[k] || '').toUpperCase() === 'S'
        if (sim('cancelado') || sim('denegado') || sim('devolvido')) continue
        if (sim('devolvido_parcial') || !(sim('faturado') || sim('autorizado'))) continue
        for (const d of p.det || []) {
          const id = String((d.produto || {}).codigo_produto || '')
          if (id && !noCatalogo[id] && estado.sem.indexOf(id) === -1) faltam[id] = true
        }
      }
      const lista = Object.keys(faltam).sort()

      const consultar = (id) => {
        try {
          const res = $http.send({
            url: 'https://app.omie.com.br/api/v1/geral/produtos/',
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              call: 'ConsultarProduto',
              app_key: appKey,
              app_secret: appSecret,
              param: [{ codigo_produto: Number(id) }],
            }),
            timeout: 15,
          })
          const bruto = String((res.json && res.json.faultstring) || '')
          const falha = bruto.toLowerCase()
          const texto = bruto.split(appKey).join('***').split(appSecret).join('***').slice(0, 200)
          if (res.statusCode === 425) return { tipo: 'bloqueado' }
          if (falha.indexOf('consumo redundante') >= 0) return { tipo: 'bloqueado' }
          if (falha.indexOf('misuse_api_process') >= 0) return { tipo: 'bloqueado' }
          if (falha.indexOf('não cadastrado para o código') >= 0) return { tipo: 'nao_encontrado' }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            const j = res.json
            if (j && j.descricao !== undefined && j.codigo) return { tipo: 'ok', j: j }
            return { tipo: 'nao_encontrado' }
          }
          if (res.statusCode === 404) return { tipo: 'nao_encontrado' }
          return { tipo: 'erro', detalhe: 'http_' + res.statusCode, texto: texto }
        } catch (_) {
          return { tipo: 'erro', detalhe: 'sem_resposta', texto: '' }
        }
      }

      const incluidos = []
      const conflitos = []
      let semCadastro = 0
      let consultados = 0
      let parou = 'fim'
      let proxima = ''
      let falhaNaLeitura = null
      estado.repetir = ''
      for (const id of lista.slice(0, MAXIMO)) {
        if (consultados > 0) sleep(350)
        const r = consultar(id)
        consultados += 1
        if (r.tipo === 'bloqueado') {
          fonte.set('estado_tecnico', 'bloqueado_omie')
          fonte.set('ultima_tentativa', new Date().toISOString())
          $app.save(fonte)
          proxima = new Date(Date.now() + GUARDA_MS).toISOString()
          parou = 'bloqueio_omie'
          break
        }
        if (r.tipo === 'erro') {
          proxima = new Date(Date.now() + ESPERA_MS).toISOString()
          estado.repetir = proxima
          parou = 'erro'
          falhaNaLeitura = { id: id, motivo: r.detalhe, texto: r.texto }
          break
        }
        if (r.tipo === 'nao_encontrado') {
          estado.sem.push(id)
          semCadastro += 1
          continue
        }
        const j = r.j
        const codigo = String(j.codigo).trim().toUpperCase()
        if (codigos[codigo] || String(j.codigo_produto) !== id) {
          // código já usado por outro produto no catálogo: não sobrescreve, avisa
          estado.sem.push(id)
          conflitos.push(codigo)
          continue
        }
        const inativo = j.inativo === true || j.inativo === 'S' || j.inativo === 'true'
        const novo = new Record($app.findCollectionByNameOrId('pcp_dados'))
        novo.set('lote', loteId)
        novo.set('chave_origem', 'omie:produtos:app1:' + codigo)
        novo.set(
          'conteudo',
          JSON.stringify({
            produto_id: id,
            codigo: codigo,
            descricao: String(j.descricao || ''),
            unidade: j.unidade ? String(j.unidade) : null,
            ativo: inativo ? 'N' : 'S',
            familia: String(j.descricao_familia || j.codigo_familia || ''),
            origem: 'consulta_por_id',
          }),
        )
        $app.save(novo)
        codigos[codigo] = true
        incluidos.push(codigo)
      }
      memoria.set('cursor', JSON.stringify(estado))
      $app.save(memoria)
      if (incluidos.length > 0) {
        const lote = $app.findRecordById('pcp_lotes', loteId)
        lote.set('total_itens', doLote(loteId).length)
        $app.save(lote)
      }
      const restantes = lista.length - incluidos.length - semCadastro - conflitos.length
      return e.json(200, {
        parou: parou,
        consultados: consultados,
        incluidos: incluidos,
        sem_cadastro: semCadastro,
        conflitos: conflitos,
        restantes: restantes,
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
