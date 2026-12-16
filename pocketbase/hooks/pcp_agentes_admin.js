// pocketbase/hooks/pcp_agentes_admin.js — SPEC-4-008 (CA-4-36, CA-4-38, CA-4-39, CA-4-41)
// Implantação no backend: 16/12/2026.
// Rotas de tela do conector dos agentes (sessão de pessoa) e os dois crons.
//
// SÓ ADMIN gerencia o MCP: perfil ativo com a área `painel` E a ação `administrar_usuarios` (mesma
// regra de pcp_usuarios.js). Sem isso, 403 sem pistas.
//   GET  /backend/v1/agentes/acessos                 lista acessos (sem hash), config e escopos
//   POST /backend/v1/agentes/acessos                 { nome, escopos } → { id, token } (token mostrado UMA vez)
//   POST /backend/v1/agentes/acessos/{id}/revogar    revoga
//   POST /backend/v1/agentes/config                  { agentes_ligados, teto_hora_por_acesso?, teto_dia_por_acesso? }
//   GET  /backend/v1/agentes/chamadas?limite=50      auditoria recente
// Propostas (qualquer perfil ativo vê só os tipos que pode decidir):
//   GET  /backend/v1/agentes/propostas?estado=pendente
//   POST /backend/v1/agentes/propostas/{id}/decidir  { decisao: 'aceitar' | 'recusar', motivo }
// Aceitar NUNCA publica, aprova, grava no Omie nem mexe em pcp_chaves_escrita. Só a requisição vira
// rascunho (pcp_requisicoes estado 'rascunho', mesma regra de pcp_requisicao_criar.js); os outros
// tipos ficam como aceitos para a pessoa fazer na tela de origem (não há rascunho no servidor).
// Crons: registro da previsão de referência (segunda 09:00 UTC = 06:00 em São Paulo) e expiração das
// propostas pendentes há mais de 7 dias (diário). Cada callback roda numa VM própria.

routerAdd(
  'GET',
  '/backend/v1/agentes/acessos',
  (e) => {
    const auth = e.auth
    if (!auth) return e.unauthorizedError('Sessão ausente ou expirada.')
    const lerLista = (v) => {
      try {
        const a = JSON.parse(v || '[]')
        return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []
      } catch (_) {
        return []
      }
    }
    let p = null
    try {
      p = $app.findFirstRecordByFilter('pcp_perfis', 'usuario = {:u}', { u: auth.id })
    } catch (_) {}
    if (
      !p ||
      !p.getBool('ativo') ||
      p.getStringSlice('areas').indexOf('painel') === -1 ||
      lerLista(p.getString('acoes')).indexOf('administrar_usuarios') === -1
    )
      return e.forbiddenError('sem_permissao')
    const ESCOPOS = {
      'ler:painel': ['painel_resumo', 'fontes_saude'],
      'ler:estoque': ['estoque_posicao', 'cobertura_estoque', 'cadastro_faltante'],
      'ler:vendas': ['vendas_semanais', 'previsao_referencia', 'erro_previsao'],
      'ler:pcp': ['parametros_estado', 'sugestoes_estado', 'programacao_atual', 'producao_estado'],
      'ler:compras': [
        'compras_abertas',
        'entregas_compra',
        'historico_precos',
        'necessidade_insumos',
      ],
      'ler:recebimento': ['recebimentos_pendentes'],
      'ler:pedidos': ['pedidos_fila', 'pedidos_parados', 'intencao_loja_online'],
      'ler:alertas': ['alertas_abertos', 'alertas_historico'],
      'ler:loops': ['loop_medicao', 'perguntas_assistente'],
      'ler:seguranca': ['seguranca_resumo'],
      'propor:pcp': ['propor_programacao'],
      'propor:compras': ['propor_requisicao', 'propor_mensagem_fornecedor'],
      'propor:alertas': ['propor_tratamento_alerta'],
      'propor:loops': ['propor_veredito_loop'],
    }
    const primeiroNome = (t) => {
      const s = String(t || '').trim()
      if (!s) return ''
      const base = s.indexOf('@') > 0 ? s.slice(0, s.indexOf('@')) : s
      const x = base.split(/[\s._\-0-9]+/).filter((y) => !!y)[0] || ''
      return x ? x.charAt(0).toUpperCase() + x.slice(1).toLowerCase() : ''
    }
    // "hoje" em São Paulo (UTC-3): desde 03:00 UTC
    const hojeSP = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10)
    const inicioDia = hojeSP + ' 03:00:00.000Z'
    const itens = $app.findRecordsByFilter('pcp_agentes_acessos', '', 'nome', 200, 0).map((a) => ({
      id: a.id,
      nome: a.getString('nome'),
      escopos: lerLista(a.getString('escopos')),
      token_dica: a.getString('token_dica'),
      ligado: a.getBool('ligado') && !a.getString('revogado_em'),
      expira_em: a.getString('expira_em') || null,
      ultimo_uso: a.getString('ultimo_uso') || null,
      criado_por_nome: primeiroNome(a.getString('criado_por')),
      revogado_em: a.getString('revogado_em') || null,
      chamadas_hoje: $app.findRecordsByFilter(
        'pcp_agentes_chamadas',
        'acesso = {:a} && created >= {:d}',
        '',
        5000,
        0,
        { a: a.id, d: inicioDia },
      ).length,
    }))
    let config = { agentes_ligados: false, teto_hora_por_acesso: 120, teto_dia_por_acesso: 600 }
    try {
      const c = $app.findRecordsByFilter('pcp_agentes_config', '', '', 1, 0)[0]
      if (c)
        config = {
          agentes_ligados: c.getBool('agentes_ligados'),
          teto_hora_por_acesso: Number(c.get('teto_hora_por_acesso') || 120),
          teto_dia_por_acesso: Number(c.get('teto_dia_por_acesso') || 600),
        }
    } catch (_) {}
    return e.json(200, {
      itens: itens,
      config: config,
      escopos_disponiveis: Object.keys(ESCOPOS)
        .sort()
        .map((k) => ({ escopo: k, ferramentas: ESCOPOS[k] })),
    })
  },
  $apis.requireAuth(),
)

routerAdd(
  'POST',
  '/backend/v1/agentes/acessos',
  (e) => {
    const auth = e.auth
    if (!auth) return e.unauthorizedError('Sessão ausente ou expirada.')
    const lerLista = (v) => {
      try {
        const a = JSON.parse(v || '[]')
        return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []
      } catch (_) {
        return []
      }
    }
    let p = null
    try {
      p = $app.findFirstRecordByFilter('pcp_perfis', 'usuario = {:u}', { u: auth.id })
    } catch (_) {}
    if (
      !p ||
      !p.getBool('ativo') ||
      p.getStringSlice('areas').indexOf('painel') === -1 ||
      lerLista(p.getString('acoes')).indexOf('administrar_usuarios') === -1
    )
      return e.forbiddenError('sem_permissao')
    const VALIDOS = [
      'ler:painel',
      'ler:estoque',
      'ler:vendas',
      'ler:pcp',
      'ler:compras',
      'ler:recebimento',
      'ler:pedidos',
      'ler:alertas',
      'ler:loops',
      'ler:seguranca',
      'propor:pcp',
      'propor:compras',
      'propor:alertas',
      'propor:loops',
    ]
    const body = e.requestInfo().body || {}
    const nome = String(body.nome || '').trim()
    const motivos = []
    if (nome.length < 3 || nome.length > 60) motivos.push('nome com 3 a 60 caracteres')
    const escopos = []
    if (!Array.isArray(body.escopos) || body.escopos.length === 0)
      motivos.push('escolha ao menos um escopo')
    else
      for (const s of body.escopos) {
        if (VALIDOS.indexOf(String(s)) === -1) motivos.push('escopo desconhecido: ' + String(s))
        else if (escopos.indexOf(String(s)) === -1) escopos.push(String(s))
      }
    if (motivos.length > 0) return e.json(422, { erro: 'dados_invalidos', motivos: motivos })
    try {
      $app.findFirstRecordByFilter('pcp_agentes_acessos', 'nome = {:n}', { n: nome })
      return e.json(409, { erro: 'nome_em_uso' })
    } catch (_) {}
    const token = 'mcf_' + $security.randomString(40)
    const r = new Record($app.findCollectionByNameOrId('pcp_agentes_acessos'))
    r.set('nome', nome)
    r.set('escopos', JSON.stringify(escopos.sort()))
    r.set('token_hash', $security.sha256(token))
    r.set('token_dica', token.slice(-4))
    r.set('ligado', true)
    r.set('dono_usuario', auth.id)
    r.set('criado_por', auth.getString('email') || auth.id)
    $app.save(r)
    return e.json(200, {
      id: r.id,
      token: token,
      aviso: 'copie agora: o token não será mostrado de novo; guarde só no cofre do Maestro',
    })
  },
  $apis.requireAuth(),
)

routerAdd(
  'POST',
  '/backend/v1/agentes/acessos/{id}/revogar',
  (e) => {
    const auth = e.auth
    if (!auth) return e.unauthorizedError('Sessão ausente ou expirada.')
    const lerLista = (v) => {
      try {
        const a = JSON.parse(v || '[]')
        return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []
      } catch (_) {
        return []
      }
    }
    let p = null
    try {
      p = $app.findFirstRecordByFilter('pcp_perfis', 'usuario = {:u}', { u: auth.id })
    } catch (_) {}
    if (
      !p ||
      !p.getBool('ativo') ||
      p.getStringSlice('areas').indexOf('painel') === -1 ||
      lerLista(p.getString('acoes')).indexOf('administrar_usuarios') === -1
    )
      return e.forbiddenError('sem_permissao')
    let a = null
    try {
      a = $app.findRecordById('pcp_agentes_acessos', e.request.pathValue('id'))
    } catch (_) {}
    if (!a) return e.notFoundError('acesso_nao_encontrado')
    if (!a.getString('revogado_em')) {
      a.set('ligado', false)
      a.set('revogado_em', new Date().toISOString())
      a.set('revogado_por', auth.getString('email') || auth.id)
      $app.save(a)
    }
    return e.json(200, { ok: true, id: a.id, revogado_em: a.getString('revogado_em') })
  },
  $apis.requireAuth(),
)

routerAdd(
  'POST',
  '/backend/v1/agentes/config',
  (e) => {
    const auth = e.auth
    if (!auth) return e.unauthorizedError('Sessão ausente ou expirada.')
    const lerLista = (v) => {
      try {
        const a = JSON.parse(v || '[]')
        return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []
      } catch (_) {
        return []
      }
    }
    let p = null
    try {
      p = $app.findFirstRecordByFilter('pcp_perfis', 'usuario = {:u}', { u: auth.id })
    } catch (_) {}
    if (
      !p ||
      !p.getBool('ativo') ||
      p.getStringSlice('areas').indexOf('painel') === -1 ||
      lerLista(p.getString('acoes')).indexOf('administrar_usuarios') === -1
    )
      return e.forbiddenError('sem_permissao')
    const body = e.requestInfo().body || {}
    const motivos = []
    if (typeof body.agentes_ligados !== 'boolean')
      motivos.push('agentes_ligados precisa ser verdadeiro ou falso')
    const teto = (v, nome) => {
      if (v === undefined || v === null) return null
      const n = Number(v)
      if (!isFinite(n) || n < 1 || n > 10000 || Math.floor(n) !== n) {
        motivos.push(nome + ' inteiro entre 1 e 10000')
        return null
      }
      return n
    }
    const th = teto(body.teto_hora_por_acesso, 'teto_hora_por_acesso')
    const td = teto(body.teto_dia_por_acesso, 'teto_dia_por_acesso')
    if (motivos.length > 0) return e.json(422, { erro: 'dados_invalidos', motivos: motivos })
    let c = null
    try {
      c = $app.findRecordsByFilter('pcp_agentes_config', '', '', 1, 0)[0] || null
    } catch (_) {}
    if (!c) c = new Record($app.findCollectionByNameOrId('pcp_agentes_config'))
    c.set('agentes_ligados', body.agentes_ligados)
    if (th !== null) c.set('teto_hora_por_acesso', th)
    if (td !== null) c.set('teto_dia_por_acesso', td)
    c.set('alterado_por', auth.getString('email') || auth.id)
    $app.save(c)
    return e.json(200, {
      agentes_ligados: c.getBool('agentes_ligados'),
      teto_hora_por_acesso: Number(c.get('teto_hora_por_acesso') || 120),
      teto_dia_por_acesso: Number(c.get('teto_dia_por_acesso') || 600),
    })
  },
  $apis.requireAuth(),
)

routerAdd(
  'GET',
  '/backend/v1/agentes/chamadas',
  (e) => {
    const auth = e.auth
    if (!auth) return e.unauthorizedError('Sessão ausente ou expirada.')
    const lerLista = (v) => {
      try {
        const a = JSON.parse(v || '[]')
        return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []
      } catch (_) {
        return []
      }
    }
    let p = null
    try {
      p = $app.findFirstRecordByFilter('pcp_perfis', 'usuario = {:u}', { u: auth.id })
    } catch (_) {}
    if (
      !p ||
      !p.getBool('ativo') ||
      p.getStringSlice('areas').indexOf('painel') === -1 ||
      lerLista(p.getString('acoes')).indexOf('administrar_usuarios') === -1
    )
      return e.forbiddenError('sem_permissao')
    let limite = Number(e.request.url.query().get('limite') || 50)
    if (!isFinite(limite) || limite < 1) limite = 50
    if (limite > 200) limite = 200
    const nomes = {}
    for (const a of $app.findRecordsByFilter('pcp_agentes_acessos', '', '', 200, 0))
      nomes[a.id] = a.getString('nome')
    const itens = $app
      .findRecordsByFilter('pcp_agentes_chamadas', '', '-created', limite, 0)
      .map((c) => {
        let filtros = {}
        try {
          filtros = JSON.parse(c.getString('filtros') || '{}') || {}
        } catch (_) {}
        return {
          acesso: nomes[c.getString('acesso')] || '(acesso apagado)',
          acesso_nome:
            nomes[c.getString('acesso')] ||
            (c.getString('acesso') === 'cron' ? 'registro automático' : '(acesso apagado)'),
          ferramenta: c.getString('ferramenta'),
          resultado: c.getString('resultado'),
          linhas: Number(c.get('linhas') || 0),
          ms: Number(c.get('ms') || 0),
          filtros: filtros,
          em: c.getString('created'),
          created: c.getString('created'),
        }
      })
    return e.json(200, { itens: itens })
  },
  $apis.requireAuth(),
)

routerAdd(
  'GET',
  '/backend/v1/agentes/propostas',
  (e) => {
    const auth = e.auth
    if (!auth) return e.unauthorizedError('Sessão ausente ou expirada.')
    let p = null
    try {
      p = $app.findFirstRecordByFilter('pcp_perfis', 'usuario = {:u}', { u: auth.id })
    } catch (_) {}
    if (!p || !p.getBool('ativo')) return e.forbiddenError('perfil_invalido')
    let acoes = []
    try {
      acoes = JSON.parse(p.getString('acoes') || '[]') || []
    } catch (_) {
      acoes = []
    }
    if (!Array.isArray(acoes)) acoes = []
    const areas = p.getStringSlice('areas')
    const ACAO = {
      programacao: 'editar_programacao',
      requisicao: 'editar_requisicao',
      mensagem_fornecedor: 'editar_requisicao',
      tratamento_alerta: 'tratar_alerta',
      veredito_loop: 'validar_loop',
    }
    const podeDecidir = (tipo) =>
      acoes.indexOf(ACAO[tipo]) !== -1 && (tipo !== 'requisicao' || areas.indexOf('compras') !== -1)
    const tipos = Object.keys(ACAO).filter(podeDecidir)
    if (tipos.length === 0) return e.json(200, { itens: [], tipos: [] })
    const estado = String(e.request.url.query().get('estado') || 'pendente')
    const itens = []
    for (const r of $app.findRecordsByFilter(
      'pcp_agentes_propostas',
      'estado = {:e}',
      '-created',
      500,
      0,
      { e: estado },
    )) {
      const tipo = r.getString('tipo')
      if (tipos.indexOf(tipo) === -1) continue
      let conteudo = {}
      let fontes = []
      try {
        conteudo = JSON.parse(r.getString('conteudo') || '{}') || {}
      } catch (_) {}
      try {
        fontes = JSON.parse(r.getString('fontes') || '[]') || []
      } catch (_) {}
      itens.push({
        id: r.id,
        tipo: tipo,
        agente: r.getString('acesso_nome'),
        chave: r.getString('chave'),
        conteudo: conteudo,
        motivo: r.getString('motivo'),
        fontes: fontes,
        estado: r.getString('estado'),
        criada_em: r.getString('created'),
        created: r.getString('created'),
        decidido_por_nome: (() => {
          const t = String(r.getString('decidido_por') || '').trim()
          if (!t) return null
          const base = t.indexOf('@') > 0 ? t.slice(0, t.indexOf('@')) : t
          const x = base.split(/[\s._\-0-9]+/).filter((y) => !!y)[0] || ''
          return x ? x.charAt(0).toUpperCase() + x.slice(1).toLowerCase() : null
        })(),
        decidido_em: r.getString('decidido_em') || null,
        motivo_decisao: r.getString('motivo_decisao') || null,
        rascunho_ref: r.getString('rascunho_ref') || null,
        pode_decidir: r.getString('estado') === 'pendente',
      })
    }
    return e.json(200, { itens: itens, tipos: tipos })
  },
  $apis.requireAuth(),
)

routerAdd(
  'POST',
  '/backend/v1/agentes/propostas/{id}/decidir',
  (e) => {
    const auth = e.auth
    if (!auth) return e.unauthorizedError('Sessão ausente ou expirada.')
    let p = null
    try {
      p = $app.findFirstRecordByFilter('pcp_perfis', 'usuario = {:u}', { u: auth.id })
    } catch (_) {}
    if (!p || !p.getBool('ativo')) return e.forbiddenError('sem_permissao')
    let acoes = []
    try {
      acoes = JSON.parse(p.getString('acoes') || '[]') || []
    } catch (_) {
      acoes = []
    }
    if (!Array.isArray(acoes)) acoes = []
    const ACAO = {
      programacao: 'editar_programacao',
      requisicao: 'editar_requisicao',
      mensagem_fornecedor: 'editar_requisicao',
      tratamento_alerta: 'tratar_alerta',
      veredito_loop: 'validar_loop',
    }
    let prop = null
    try {
      prop = $app.findRecordById('pcp_agentes_propostas', e.request.pathValue('id'))
    } catch (_) {}
    if (!prop) return e.notFoundError('proposta_nao_encontrada')
    const tipo = prop.getString('tipo')
    if (
      acoes.indexOf(ACAO[tipo]) === -1 ||
      (tipo === 'requisicao' && p.getStringSlice('areas').indexOf('compras') === -1)
    )
      return e.forbiddenError('sem_permissao')
    if (prop.getString('estado') !== 'pendente')
      return e.json(409, { erro: 'ja_decidida', estado: prop.getString('estado') })
    const body = e.requestInfo().body || {}
    const decisao = String(body.decisao || '')
    const motivo = String(body.motivo || '')
      .trim()
      .slice(0, 1000)
    if (decisao !== 'aceitar' && decisao !== 'recusar')
      return e.json(422, { erro: 'dados_invalidos', motivos: ['decisao: aceitar ou recusar'] })
    if (decisao === 'recusar' && !motivo)
      return e.json(422, { erro: 'dados_invalidos', motivos: ['recusar exige o motivo'] })
    const quem = auth.getString('email') || auth.id
    let conteudo = {}
    try {
      conteudo = JSON.parse(prop.getString('conteudo') || '{}') || {}
    } catch (_) {}
    let rascunho = ''
    let orientacao = ''
    if (decisao === 'aceitar') {
      if (tipo === 'requisicao') {
        // mesma regra de pcp_requisicao_criar.js: item precisa estar no catálogo (ou exceção aberta)
        const norm = (c) =>
          String(c || '')
            .trim()
            .toUpperCase()
        const item = norm(conteudo.insumo)
        let unidade = null
        try {
          const f = $app.findFirstRecordByFilter(
            'pcp_fontes',
            "fonte = 'omie' && recurso = 'produtos' && aplicativo_ref = 'app1'",
            {},
          )
          const lote = f.getString('lote_ativo')
          if (lote) {
            for (const r of $app.findRecordsByFilter('pcp_dados', 'lote = {:l}', 'id', 10000, 0, {
              l: lote,
            })) {
              try {
                const c = JSON.parse(r.getString('conteudo') || '{}') || {}
                if (norm(c.codigo) === item) {
                  unidade = String(c.unidade || '').trim()
                  break
                }
              } catch (_) {}
            }
          }
        } catch (_) {}
        const origem = 'agente:' + prop.id
        if (unidade === null) {
          let excecao = false
          try {
            $app.findFirstRecordByFilter(
              'pcp_excecoes_compra',
              "item = {:i} && documento = 'requisicao' && documento_id = {:d} && estado = 'aberta'",
              { i: item, d: origem },
            )
            excecao = true
          } catch (_) {}
          if (!excecao)
            return e.json(422, {
              erro: 'cadastrar_no_omie',
              motivo:
                'item fora do catálogo: cadastrar no Omie antes de comprar (a proposta segue pendente)',
            })
          unidade = ''
        }
        let jaExiste = null
        try {
          jaExiste = $app.findFirstRecordByFilter('pcp_requisicao_origens', 'origem = {:o}', {
            o: origem,
          })
        } catch (_) {}
        if (jaExiste) rascunho = jaExiste.getString('requisicao')
        else {
          try {
            $app.runInTransaction((tx) => {
              const r = new Record(tx.findCollectionByNameOrId('pcp_requisicoes'))
              r.set('fornecedor', String(conteudo.fornecedor || '').trim() || 'a definir')
              r.set(
                'itens',
                JSON.stringify([
                  {
                    item: item,
                    fornecedor: String(conteudo.fornecedor || '').trim() || null,
                    quantidadeEstoque: Number(conteudo.quantidade),
                    unidadeEstoque: unidade,
                    apresentacao: null,
                    unidadeCompra: null,
                    quantidadeCompra: null,
                    fatorUsado: null,
                    fatorVersao: null,
                    pendencias: ['sem fator confirmado: quantidade só na unidade de estoque'],
                  },
                ]),
              )
              r.set('data_necessaria', String(conteudo.data_necessaria || ''))
              r.set('emergencial', false)
              r.set('motivo_emergencia', '')
              r.set('estado', 'rascunho')
              r.set('versao', 1)
              r.set('origem', JSON.stringify([origem]))
              r.set('criado_por', quem)
              r.set('criado_em', new Date().toISOString())
              tx.save(r)
              const o = new Record(tx.findCollectionByNameOrId('pcp_requisicao_origens'))
              o.set('origem', origem)
              o.set('requisicao', r.id)
              tx.save(o)
              rascunho = r.id
            })
          } catch (_) {
            return e.json(409, {
              erro: 'conflito',
              motivo: 'outra decisão chegou ao mesmo tempo; recarregue',
            })
          }
        }
        orientacao =
          'requisição criada em rascunho; enviar para cotação e aprovação segue em Compras > Requisições'
      } else if (tipo === 'programacao') {
        orientacao =
          'o servidor não guarda rascunho de programação: monte a semana na tela Planejamento a partir desta proposta e publique por lá'
      } else if (tipo === 'mensagem_fornecedor') {
        orientacao = 'o sistema não envia mensagens: copie o texto da proposta'
      } else if (tipo === 'tratamento_alerta') {
        orientacao =
          'o alerta não muda por aqui: registre a ação na tela Alertas, usando o texto da proposta'
      } else if (tipo === 'veredito_loop') {
        orientacao = 'o veredito continua sendo registrado na tela do loop'
      }
    }
    prop.set('estado', decisao === 'aceitar' ? 'aceita' : 'recusada')
    prop.set('decidido_por', quem)
    prop.set('decidido_em', new Date().toISOString())
    prop.set('motivo_decisao', motivo)
    prop.set('rascunho_ref', rascunho)
    $app.save(prop)
    return e.json(200, {
      ok: true,
      estado: prop.getString('estado'),
      rascunho_ref: rascunho || null,
      orientacao: orientacao || null,
      conteudo: conteudo,
    })
  },
  $apis.requireAuth(),
)

// Registro da previsão de referência: segunda 09:00 UTC (06:00 em São Paulo).
cronAdd('pcp_agentes_previsao_semana', '0 9 * * 1', () => {
  const registrarFalha = (motivo) => {
    try {
      const r = new Record($app.findCollectionByNameOrId('pcp_agentes_chamadas'))
      r.set('acesso', 'cron')
      r.set('ferramenta', 'cron_previsao')
      r.set('filtros', JSON.stringify({ motivo: String(motivo).slice(0, 200) }))
      r.set('resultado', 'erro')
      r.set('linhas', 0)
      r.set('ms', 0)
      $app.save(r)
    } catch (_) {}
  }
  const semanaIso = (dataIso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dataIso || ''))
    if (!m) return null
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
    const segunda = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000)
    const quinta = new Date(segunda.getTime() + 3 * 86400000)
    const ano = quinta.getUTCFullYear()
    const jan4 = new Date(Date.UTC(ano, 0, 4))
    const segJan4 = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86400000)
    const n = 1 + Math.round((segunda.getTime() - segJan4.getTime()) / (7 * 86400000))
    return ano + '-W' + (n < 10 ? '0' : '') + n
  }
  let fonte = null
  try {
    fonte = $app.findFirstRecordByFilter(
      'pcp_fontes',
      "fonte = 'omie' && recurso = 'vendas_90d' && aplicativo_ref = 'app1'",
      {},
    )
  } catch (_) {}
  if (!fonte || !fonte.getString('lote_ativo'))
    return registrarFalha('vendas dos 90 dias sem lote ativo')
  const sucesso = fonte.getString('ultimo_sucesso')
  const idade = sucesso ? Date.now() - new Date(sucesso.replace(' ', 'T')).getTime() : Infinity
  if (!(idade <= 8 * 86400000))
    return registrarFalha('lote dos 90 dias mais velho que 8 dias: nada gravado')
  const hoje = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10)
  const semana = semanaIso(hoje)
  const lote = fonte.getString('lote_ativo')
  const vend = {}
  let pag = 0
  while (pag < 5) {
    const regs = $app.findRecordsByFilter('pcp_dados', 'lote = {:l}', 'id', 2000, pag * 2000, {
      l: lote,
    })
    for (const r of regs) {
      let p = {}
      try {
        p = JSON.parse(r.getString('conteudo') || '{}') || {}
      } catch (_) {}
      const info = p.infoCadastro || {}
      const sim = (k) => String(info[k] || '').toUpperCase() === 'S'
      const fora = sim('cancelado') || sim('denegado') || sim('devolvido')
      if (fora || sim('devolvido_parcial') || !(sim('faturado') || sim('autorizado'))) continue
      for (const d of p.det || []) {
        const pr = d.produto || {}
        const q = Number(pr.quantidade)
        if (!pr.codigo_produto || !isFinite(q) || q < 0) continue
        if (/^[1-7]\.?949$/.test(String(pr.cfop || '').trim())) continue // remessa fora
        const k = String(pr.codigo_produto) + '|' + (String(pr.unidade || '').toUpperCase() || '?')
        vend[k] = (vend[k] || 0) + q
      }
    }
    if (regs.length < 2000) break
    pag++
  }
  const col = $app.findCollectionByNameOrId('pcp_previsoes_semana')
  let gravadas = 0
  for (const k of Object.keys(vend)) {
    const produto = k.split('|')[0]
    const unidade = k.split('|')[1]
    try {
      $app.findFirstRecordByFilter(
        'pcp_previsoes_semana',
        'semana = {:s} && produto = {:p} && unidade = {:u}',
        { s: semana, p: produto, u: unidade },
      )
      continue
    } catch (_) {}
    const media = vend[k] / 90
    const r = new Record(col)
    r.set('semana', semana)
    r.set('produto', produto)
    r.set('unidade', unidade)
    r.set('media_diaria_90d', Math.round(media * 1000) / 1000)
    r.set('projecao_7d', Math.round(media * 7 * 1000) / 1000)
    r.set('margem', null) // margem não aprovada: nunca vira zero
    r.set('pedidos_firmes', null) // fonte ainda não ligada
    r.set('demanda_alvo', null)
    r.set('margem_aprovada', false)
    r.set('metodo', 'baseline90-v1')
    r.set('lote_vendas_ref', lote)
    r.set('gerado_em', new Date().toISOString())
    $app.save(r)
    gravadas++
  }
  console.log('pcp_agentes_previsao_semana', semana, gravadas)
})

// Expiração das propostas pendentes há mais de 7 dias (diário, 09:30 UTC).
cronAdd('pcp_agentes_expirar_propostas', '30 9 * * *', () => {
  const limite = new Date(Date.now() - 7 * 86400000).toISOString().replace('T', ' ')
  const lista = $app.findRecordsByFilter(
    'pcp_agentes_propostas',
    "estado = 'pendente' && created < {:d}",
    '',
    1000,
    0,
    { d: limite },
  )
  for (const r of lista) {
    r.set('estado', 'expirada')
    r.set('decidido_em', new Date().toISOString())
    r.set('motivo_decisao', 'sem decisão em 7 dias')
    $app.save(r)
  }
})
