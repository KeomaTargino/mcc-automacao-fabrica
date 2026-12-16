// pocketbase/hooks/pcp_agentes_mcp.js — SPEC-4-008 (CA-4-36, CA-4-37, CA-4-38, CA-4-39, CA-4-41)
// Implantação no backend: 16/12/2026.
// POST /backend/v1/agentes/mcp — servidor MCP (JSON-RPC 2.0, resposta JSON sem streaming) dos
// agentes do Maestro. SÓ LÊ tabelas do próprio sistema e SÓ ESCREVE auditoria, último uso e
// propostas pendentes. Nenhuma chamada externa: as leituras do Omie e da Nuvemshop continuam sendo
// feitas pelo sistema, com os limites dele.
//
// Quem usa: SÓ ADMIN. O token (Authorization: Bearer mcf_…) pertence a um acesso criado por um
// admin (perfil ativo com a área `painel` E a ação `administrar_usuarios`). A cada chamada o servidor
// confere: acesso ligado, não revogado e não expirado; dono ainda admin e ativo (senão 401 sem
// pistas); interruptor geral ligado (senão 503); teto por hora e por dia (senão `limite`).
// Escopo por acesso: ferramenta fora do escopo não aparece em tools/list e devolve `sem_acesso`.
// Regras de src/lib/pcp/agentes.ts (repetidas aqui: hooks não importam TypeScript). Cada callback
// roda numa VM própria: listas e funções de apoio ficam DENTRO do callback.
routerAdd('POST', '/backend/v1/agentes/mcp', (e) => {
  const inicio = Date.now()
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
  const TIPO_PROPOSTA = {
    propor_programacao: 'programacao',
    propor_requisicao: 'requisicao',
    propor_mensagem_fornecedor: 'mensagem_fornecedor',
    propor_tratamento_alerta: 'tratamento_alerta',
    propor_veredito_loop: 'veredito_loop',
  }
  const lerLista = (v) => {
    try {
      const a = JSON.parse(v || '[]')
      return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []
    } catch (_) {
      return []
    }
  }
  const naoAutorizado = () => e.json(401, { erro: 'nao_autorizado' })

  // ---------- autenticação ----------
  let token = ''
  try {
    const h = e.requestInfo().headers || {}
    token = String(h['authorization'] || h['x_agente_token'] || '').trim()
  } catch (_) {}
  if (!token) {
    try {
      token = String(e.request.header.get('Authorization') || '').trim()
    } catch (_) {}
  }
  if (token.toLowerCase().indexOf('bearer ') === 0) token = token.slice(7).trim()
  if (!token || token.indexOf('mcf_') !== 0 || token.length < 20) return naoAutorizado()
  let acesso = null
  try {
    acesso = $app.findFirstRecordByFilter('pcp_agentes_acessos', 'token_hash = {:h}', {
      h: $security.sha256(token),
    })
  } catch (_) {}
  if (!acesso || !acesso.getBool('ligado') || acesso.getString('revogado_em')) {
    return naoAutorizado()
  }
  const expira = acesso.getString('expira_em')
  if (expira && new Date(expira.replace(' ', 'T')).getTime() < Date.now()) return naoAutorizado()
  // dono ainda admin?
  let donoOk = false
  try {
    const pd = $app.findFirstRecordByFilter('pcp_perfis', 'usuario = {:u}', {
      u: acesso.getString('dono_usuario'),
    })
    donoOk =
      pd.getBool('ativo') &&
      pd.getStringSlice('areas').indexOf('painel') !== -1 &&
      lerLista(pd.getString('acoes')).indexOf('administrar_usuarios') !== -1
  } catch (_) {
    donoOk = false
  }
  if (!donoOk) return naoAutorizado()
  let config = null
  try {
    const cs = $app.findRecordsByFilter('pcp_agentes_config', '', '', 1, 0)
    config = cs.length > 0 ? cs[0] : null
  } catch (_) {}
  if (!config || !config.getBool('agentes_ligados')) {
    return e.json(503, { erro: 'agentes desligados' })
  }

  const escopos = lerLista(acesso.getString('escopos')).filter((s) => !!ESCOPOS[s])
  const permitidas = ['propostas_minhas']
  for (const s of escopos) {
    for (const f of ESCOPOS[s]) if (permitidas.indexOf(f) === -1) permitidas.push(f)
  }

  // ---------- JSON-RPC ----------
  const body = e.requestInfo().body || {}
  const metodo = String(body.method || '')
  const id = body.id === undefined ? null : body.id
  const responder = (result) => e.json(200, { jsonrpc: '2.0', id: id, result: result })
  const erroRpc = (code, msg) =>
    e.json(200, { jsonrpc: '2.0', id: id, error: { code: code, message: msg } })

  if (metodo.indexOf('notifications/') === 0) return e.noContent(202)
  if (metodo === 'initialize') {
    return responder({
      protocolVersion: '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'mcc-fabrica', version: '1.0.0' },
      instructions:
        'Sistema da fábrica American Goodies. Só leitura de tabelas do sistema e propostas para uma pessoa decidir. ' +
        'Nunca chama o Omie. Dado ausente vem null com o motivo em lacunas; nunca trate como zero.',
    })
  }
  if (metodo === 'ping') return responder({})

  // ---------- helpers de dados ----------
  const norm = (c) =>
    String(c || '')
      .trim()
      .toUpperCase()
  const agoraIso = () => new Date().toISOString()
  const hojeSP = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10)
  const diaNum = (iso) =>
    Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000
  const paraIso = (v) => {
    const s = String(v || '').trim()
    let m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(s)
    if (m) return m[3] + '-' + m[2] + '-' + m[1]
    m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
    return m ? m[1] + '-' + m[2] + '-' + m[3] : null
  }
  const horasDesde = (dt) => {
    const s = String(dt || '').trim()
    if (!s) return null
    const t = new Date(s.replace(' ', 'T')).getTime()
    return isFinite(t) ? Math.round((Date.now() - t) / 360000) / 10 : null
  }
  const r3 = (n) => Math.round(n * 1000) / 1000
  const primeiroNome = (t) => {
    const s = String(t || '').trim()
    if (!s) return ''
    const base = s.indexOf('@') > 0 ? s.slice(0, s.indexOf('@')) : s
    const p = base.split(/[\s._\-0-9]+/).filter((x) => !!x)[0] || ''
    return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : ''
  }
  const semanaIso = (dataIso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dataIso || ''))
    if (!m) return null
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
    const dow = (d.getUTCDay() + 6) % 7
    const segunda = new Date(d.getTime() - dow * 86400000)
    const quinta = new Date(segunda.getTime() + 3 * 86400000)
    const ano = quinta.getUTCFullYear()
    const jan4 = new Date(Date.UTC(ano, 0, 4))
    const segJan4 = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86400000)
    const n = 1 + Math.round((segunda.getTime() - segJan4.getTime()) / (7 * 86400000))
    return {
      semana: ano + '-W' + (n < 10 ? '0' : '') + n,
      segunda: segunda.toISOString().slice(0, 10),
    }
  }
  const ehRemessa = (cfop) => /^[1-7]\.?949$/.test(String(cfop || '').trim())
  const LIMITE_LOTE = 10000
  const meta = (fonte, recurso) => {
    try {
      const f = $app.findFirstRecordByFilter(
        'pcp_fontes',
        "fonte = {:f} && recurso = {:r} && aplicativo_ref = 'app1'",
        { f: fonte, r: recurso },
      )
      return {
        lote_ativo: f.getString('lote_ativo') || '',
        ultimo_sucesso: f.getString('ultimo_sucesso') || null,
        ultima_tentativa: f.getString('ultima_tentativa') || null,
        estado_tecnico: f.getString('estado_tecnico') || '',
      }
    } catch (_) {
      return null
    }
  }
  const lacunasGlobais = []
  const itensLote = (m) => {
    if (!m || !m.lote_ativo) return null
    const out = []
    let pag = 0
    while (out.length < LIMITE_LOTE) {
      const regs = $app.findRecordsByFilter('pcp_dados', 'lote = {:l}', 'id', 2000, pag * 2000, {
        l: m.lote_ativo,
      })
      for (const r of regs) {
        try {
          out.push(JSON.parse(r.getString('conteudo') || '{}') || {})
        } catch (_) {}
      }
      if (regs.length < 2000) break
      pag += 1
    }
    if (out.length >= LIMITE_LOTE)
      lacunasGlobais.push('lote maior que o limite de leitura do conector (' + LIMITE_LOTE + ')')
    return out
  }
  const periodoLote = (m) => {
    try {
      const lt = $app.findRecordById('pcp_lotes', m.lote_ativo)
      const c = $app.findRecordById('pcp_execucoes', lt.getString('execucao')).getString('cursor')
      if (c.indexOf('|') > 0) return { de: paraIso(c.split('|')[0]), ate: paraIso(c.split('|')[1]) }
    } catch (_) {}
    return null
  }
  const avisoFonte = (m, nome) => {
    if (!m || !m.lote_ativo) return nome + ': sem leitura guardada'
    if (m.estado_tecnico && m.estado_tecnico !== 'ok')
      return (
        nome +
        ': a última tentativa de leitura falhou (' +
        m.estado_tecnico +
        '); dado do último sucesso'
      )
    return null
  }
  let cacheCatalogo = null
  const catalogo = () => {
    if (cacheCatalogo) return cacheCatalogo
    cacheCatalogo = { porId: {}, porCodigo: {}, meta: meta('omie', 'produtos') }
    const arr = itensLote(cacheCatalogo.meta) || []
    for (const p of arr) {
      const reg = {
        produto_id: String(p.produto_id || ''),
        codigo: String(p.codigo || ''),
        descricao: String(p.descricao || ''),
        unidade: p.unidade ? String(p.unidade).toUpperCase() : null,
        familia: String(p.familia || ''),
      }
      if (reg.produto_id) cacheCatalogo.porId[reg.produto_id] = reg
      if (reg.codigo) cacheCatalogo.porCodigo[norm(reg.codigo)] = reg
    }
    return cacheCatalogo
  }
  let cacheFamilias = null
  const familiaDe = (codigo, produtoId) => {
    if (!cacheFamilias) {
      cacheFamilias = {}
      try {
        for (const r of $app.findRecordsByFilter('pcp_familias', '', 'familia', 5000, 0))
          cacheFamilias[norm(r.getString('produto'))] = r.getString('familia')
      } catch (_) {}
    }
    const c = cacheFamilias[norm(codigo)] || cacheFamilias[norm(produtoId)]
    if (c) return c
    const cat = catalogo().porId[String(produtoId || '')]
    return cat && cat.familia ? cat.familia : null
  }
  // vendas confirmadas do lote dos 90 dias (mesma regra de pcp_numeros90.js)
  let cacheVendas = null
  const vendas = (incluirRemessa) => {
    const k = incluirRemessa ? 'com' : 'sem'
    if (cacheVendas && cacheVendas[k]) return cacheVendas[k]
    cacheVendas = cacheVendas || {}
    const m = meta('omie', 'vendas_90d')
    const res = { meta: m, periodo: null, linhas: [], remessa_fora: 0, com_cfop: false }
    const itens = itensLote(m)
    if (itens) {
      res.periodo = periodoLote(m)
      res.com_cfop = itens.length > 0 && itens.every((p) => p.com_cfop === true)
      for (const p of itens) {
        const info = p.infoCadastro || {}
        const sim = (x) => String(info[x] || '').toUpperCase() === 'S'
        const fora = sim('cancelado') || sim('denegado') || sim('devolvido')
        const confirmado =
          !fora && !sim('devolvido_parcial') && (sim('faturado') || sim('autorizado'))
        if (!confirmado) continue
        const data = paraIso(info.dFat)
        for (const d of p.det || []) {
          const pr = d.produto || {}
          const q = Number(pr.quantidade)
          if (!pr.codigo_produto || !isFinite(q) || q < 0) continue
          if (!incluirRemessa && ehRemessa(pr.cfop)) {
            res.remessa_fora += q
            continue
          }
          res.linhas.push({
            produto_id: String(pr.codigo_produto),
            unidade: String(pr.unidade || '').toUpperCase() || '?',
            quantidade: q,
            data: data,
          })
        }
      }
    }
    cacheVendas[k] = res
    return res
  }
  const vendido90 = (v) => {
    const por = {}
    for (const l of v.linhas) {
      const x = por[l.produto_id] || (por[l.produto_id] = {})
      x[l.unidade] = (x[l.unidade] || 0) + l.quantidade
    }
    return por
  }
  // parâmetros aprovados
  const paramProducao = () => {
    try {
      const l = $app.findRecordsByFilter('pcp_parametros', '', '-versao', 1, 0)
      if (l.length === 0) return null
      let p = null
      try {
        p = JSON.parse(l[0].getString('parametros') || 'null')
      } catch (_) {}
      return {
        versao: Number(l[0].get('versao') || 0),
        aprovado_em: l[0].getString('aprovado_em'),
        p: p || {},
      }
    } catch (_) {
      return null
    }
  }
  let cacheAlerta = null
  const paramAlerta = () => {
    if (cacheAlerta !== null) return cacheAlerta
    cacheAlerta = false
    try {
      const l = $app.findRecordsByFilter('pcp_parametros_alerta', '', '-versao', 1, 0)
      if (l.length > 0) {
        let doc = { itens: [] }
        try {
          doc = JSON.parse(l[0].getString('parametros') || '{}') || doc
        } catch (_) {}
        cacheAlerta = { versao: Number(l[0].get('versao') || 0), doc: doc }
      }
    } catch (_) {}
    return cacheAlerta
  }
  const efetivoAlerta = (codigo, produtoId, campo) => {
    const pa = paramAlerta()
    if (!pa) return null
    const itens = pa.doc.itens || []
    const achar = (escopo, chave) =>
      itens.find((i) => i.escopo === escopo && norm(i.chave) === norm(chave))
    const fam = familiaDe(codigo, produtoId)
    const fontes = [
      achar('produto', codigo),
      achar('produto', produtoId),
      fam ? achar('familia', fam) : null,
    ]
    for (const f of fontes) {
      if (f && typeof f[campo] === 'number' && isFinite(f[campo]) && f[campo] >= 0) return f[campo]
    }
    return null
  }
  const num = (v, padrao, min, max) => {
    const n = Number(v)
    if (v === undefined || v === null || v === '' || !isFinite(n)) return padrao
    return Math.max(min, Math.min(max, Math.floor(n)))
  }
  const contem = (texto, filtro) =>
    !filtro ||
    String(texto || '')
      .toLowerCase()
      .indexOf(String(filtro).toLowerCase()) !== -1
  const paginar = (lista, args) => {
    const pagina = num(args.pagina, 1, 1, 100000)
    const ini = (pagina - 1) * 200
    return { pagina: pagina, total: lista.length, itens: lista.slice(ini, ini + 200) }
  }
  const saida = (fonte, periodo, atualizado, lacunas, pag, dados) => {
    const lac = (lacunas || []).filter((x) => !!x)
    for (const g of lacunasGlobais) if (lac.indexOf(g) === -1) lac.push(g)
    const o = {
      fonte: fonte,
      periodo: periodo,
      atualizado_em: atualizado || null,
      lacunas: lac,
      pagina: pag ? pag.pagina : 1,
      total: pag ? pag.total : null,
    }
    for (const k of Object.keys(dados || {})) o[k] = dados[k]
    if (pag) o.itens = pag.itens
    return o
  }
  const comprados = () => {
    const s = {}
    try {
      for (const r of $app.findRecordsByFilter('pcp_entregas_compra', '', '-lido_em', 5000, 0))
        s[r.getString('produto_id')] = true
    } catch (_) {}
    try {
      for (const r of $app.findRecordsByFilter('pcp_precos_compra', '', '-created', 5000, 0))
        s[r.getString('produto_id')] = true
    } catch (_) {}
    return s
  }
  const posicaoEstoque = () => {
    const m = meta('omie', 'estoque')
    return { meta: m, itens: itensLote(m) }
  }

  // ---------- ferramentas de leitura ----------
  const LEITURA = {}

  LEITURA.painel_resumo = () => {
    const est = posicaoEstoque()
    const lac = []
    let estoque = null
    if (est.itens) {
      let ausente = 0
      for (const it of est.itens) if (it.saldo === null || it.saldo === undefined) ausente++
      estoque = {
        linhas: est.itens.length,
        saldo_ausente: ausente,
        ultimo_sucesso: est.meta.ultimo_sucesso,
        estado_tecnico: est.meta.estado_tecnico,
      }
    }
    lac.push(avisoFonte(est.meta, 'estoque'))
    const mp = meta('omie', 'pedidos')
    const ped = itensLote(mp)
    let pedidos = null
    if (ped) {
      const vistos = {}
      const etapas = {}
      let unicos = 0
      for (const p of ped) {
        const cab = p.cabecalho || {}
        const k = String(cab.codigo_pedido || '')
        if (k && !vistos[k]) {
          vistos[k] = true
          unicos++
          const et = String(cab.etapa || 'sem_etapa')
          etapas[et] = (etapas[et] || 0) + 1
        }
      }
      pedidos = {
        oficiais_por_id_unico: unicos,
        por_etapa: etapas,
        ultimo_sucesso: mp.ultimo_sucesso,
      }
    }
    lac.push(avisoFonte(mp, 'pedidos do Omie'))
    const reqs = {}
    for (const r of $app.findRecordsByFilter('pcp_requisicoes', '', '-created', 500, 0))
      reqs[r.getString('estado')] = (reqs[r.getString('estado')] || 0) + 1
    let atrasadas = 0
    const hoje = hojeSP()
    for (const l of $app.findRecordsByFilter('pcp_entregas_compra', '', 'data_prevista', 5000, 0)) {
      const rest =
        Number(l.get('quantidade_pedida') || 0) - Number(l.get('quantidade_recebida') || 0)
      const prev = l.getString('data_prevista')
      if (!l.getBool('cancelado') && rest > 0 && prev && prev < hoje) atrasadas++
    }
    const progs = $app.findRecordsByFilter('pcp_programacoes', '', '-versao', 1, 0)
    const alertas = {}
    for (const a of $app.findRecordsByFilter(
      'pcp_alertas',
      "estado != 'tratado'",
      '-atualizado_em',
      2000,
      0,
    ))
      alertas[a.getString('gravidade') || 'sem_gravidade'] =
        (alertas[a.getString('gravidade') || 'sem_gravidade'] || 0) + 1
    return saida(
      'sistema da fábrica (lotes lidos do Omie e da Nuvemshop + registros do sistema)',
      'situação atual',
      est.meta ? est.meta.ultimo_sucesso : null,
      lac,
      null,
      {
        estoque: estoque,
        pedidos: pedidos,
        compras: { requisicoes_por_estado: reqs, entregas_atrasadas: atrasadas },
        producao: {
          programacao_versao: progs.length > 0 ? Number(progs[0].get('versao')) : null,
          programacao_publicada_em: progs.length > 0 ? progs[0].getString('publicada_em') : null,
        },
        alertas_abertos_por_gravidade: alertas,
      },
    )
  }

  LEITURA.fontes_saude = () => {
    const lista = []
    for (const f of $app.findRecordsByFilter(
      'pcp_fontes',
      "aplicativo_ref = 'app1'",
      'fonte',
      200,
      0,
    )) {
      let ult = null
      try {
        const ex = $app.findRecordsByFilter(
          'pcp_execucoes',
          'fonte = {:f} && recurso = {:r}',
          '-created',
          1,
          0,
          { f: f.getString('fonte'), r: f.getString('recurso') },
        )
        ult = ex.length > 0 ? ex[0] : null
      } catch (_) {}
      const cod = ult ? ult.getString('erro_codigo') : ''
      const msg = ult ? ult.getString('erro_mensagem') : ''
      const quando = ult ? ult.getString('fim') || ult.getString('created') : ''
      const bloqueio = /425|MISUSE|redundante/i.test(cod + ' ' + msg)
      let proxima = null
      if (bloqueio && quando) {
        const t = new Date(quando.replace(' ', 'T')).getTime() + 12 * 3600000
        if (t > Date.now()) proxima = new Date(t).toISOString()
      }
      lista.push({
        fonte: f.getString('fonte'),
        recurso: f.getString('recurso'),
        ultimo_sucesso: f.getString('ultimo_sucesso') || null,
        idade_horas: horasDesde(f.getString('ultimo_sucesso')),
        estado_tecnico: f.getString('estado_tecnico') || null,
        ultima_execucao_estado: ult ? ult.getString('estado') : null,
        erro_codigo: cod || null,
        erro_resumo: msg ? String(msg).slice(0, 160) : null,
        bloqueio_por_excesso: bloqueio && !!proxima,
        proxima_janela: proxima,
      })
    }
    const hist = []
    try {
      for (const c of $app.findRecordsByFilter(
        'pcp_historico_vendas_cobertura',
        '',
        'periodo',
        100,
        0,
      ))
        hist.push({
          periodo: c.getString('periodo'),
          completo: c.getBool('completo'),
          lido_em: c.getString('lido_em') || null,
        })
    } catch (_) {}
    return saida('controle de leituras do sistema', 'situação atual', agoraIso(), [], null, {
      leituras: lista,
      historico_vendas_por_mes: hist,
      regra: 'o conector nunca dispara leitura; quem lê o Omie é o sistema, com limite',
    })
  }

  LEITURA.estoque_posicao = (args) => {
    const est = posicaoEstoque()
    if (!est.itens)
      return saida(
        'estoque lido do Omie',
        'posição atual',
        null,
        ['estoque: sem leitura guardada'],
        paginar([], args),
        {},
      )
    const tipo = String(args.tipo || 'todos')
    const vend = tipo === 'acabado' ? vendido90(vendas(false)) : null
    const comp = tipo === 'insumo' ? comprados() : null
    const lista = []
    for (const it of est.itens) {
      const pid = String(it.produto_id || '')
      if (!contem(String(it.codigo || '') + ' ' + String(it.descricao || ''), args.produto))
        continue
      if (args.local && !contem(it.local_id, args.local)) continue
      if (vend && !vend[pid]) continue
      if (comp && !comp[pid]) continue
      const fam = familiaDe(it.codigo, pid)
      if (args.familia && !contem(fam, args.familia)) continue
      const saldo = it.saldo === undefined ? null : it.saldo
      lista.push({
        codigo: it.codigo || null,
        descricao: it.descricao || null,
        familia: fam,
        local: it.local_id || null,
        unidade: it.unidade || null,
        saldo: saldo,
        saldo_negativo: typeof saldo === 'number' && saldo < 0,
      })
    }
    const lac = [avisoFonte(est.meta, 'estoque')]
    if (tipo !== 'todos')
      lac.push(
        'acabado/insumo classificado pelo uso (vendido nos 90 dias / comprado); o catálogo não traz o tipo',
      )
    if (lista.some((x) => x.saldo === null))
      lac.push('linhas com saldo ausente na leitura (null, não zero)')
    return saida(
      'estoque lido do Omie',
      'posição atual do último lote',
      est.meta.ultimo_sucesso,
      lac,
      paginar(lista, args),
      {},
    )
  }

  LEITURA.cobertura_estoque = (args) => {
    const est = posicaoEstoque()
    const v = vendas(false)
    const lac = [avisoFonte(est.meta, 'estoque'), avisoFonte(v.meta, 'vendas dos 90 dias')]
    if (!est.itens)
      return saida('estoque e vendas lidos do Omie', null, null, lac, paginar([], args), {})
    const tipo = String(args.tipo || 'todos')
    const vend = vendido90(v)
    const comp = comprados()
    const pp = paramProducao()
    const horizonte =
      pp && pp.p && typeof pp.p.horizonte_dias === 'number' && pp.p.horizonte_dias > 0
        ? pp.p.horizonte_dias
        : null
    if (horizonte === null)
      lac.push('horizonte de produção não aprovado: acabados sem classificação')
    if (!paramAlerta())
      lac.push('parâmetros de alerta não aprovados: sem estoque mínimo nem prazo de fornecedor')
    // soma por produto e unidade; um local sem saldo deixa o produto sem dado
    const porProd = {}
    for (const it of est.itens) {
      const pid = String(it.produto_id || '')
      if (!pid) continue
      const k = pid + '|' + String(it.unidade || '').toUpperCase()
      const x =
        porProd[k] ||
        (porProd[k] = {
          pid: pid,
          codigo: it.codigo,
          descricao: it.descricao,
          unidade: String(it.unidade || '').toUpperCase(),
          saldo: 0,
          ausente: false,
        })
      if (it.saldo === null || it.saldo === undefined || !isFinite(Number(it.saldo)))
        x.ausente = true
      else x.saldo += Number(it.saldo)
    }
    const lista = []
    for (const k of Object.keys(porProd)) {
      const x = porProd[k]
      const ehAcabado = !!vend[x.pid]
      const ehInsumo = !ehAcabado && !!comp[x.pid]
      const t = ehAcabado ? 'acabado' : ehInsumo ? 'insumo' : 'sem_uso_conhecido'
      if (tipo !== 'todos' && t !== tipo) continue
      const fam = familiaDe(x.codigo, x.pid)
      if (args.familia && !contem(fam, args.familia)) continue
      const saldo = x.ausente ? null : r3(x.saldo)
      let res = null
      if (t === 'insumo') {
        res = {
          media_diaria: null,
          dias: null,
          situacao: 'sem_dado',
          motivo:
            'consumo previsto do insumo depende das fichas técnicas, que ainda não têm leitura guardada',
        }
      } else if (t === 'acabado') {
        const minimo = efetivoAlerta(x.codigo, x.pid, 'estoqueMinimo')
        if (saldo === null)
          res = {
            media_diaria: null,
            dias: null,
            situacao: 'sem_dado',
            motivo: 'saldo ausente na leitura',
          }
        else if (vend[x.pid][x.unidade] === undefined)
          res = {
            media_diaria: null,
            dias: null,
            situacao: 'sem_dado',
            motivo: 'unidade da venda diferente da unidade do estoque',
          }
        else {
          const media = vend[x.pid][x.unidade] / 90
          if (!(media > 0))
            res = {
              media_diaria: 0,
              dias: null,
              situacao: 'sem_dado',
              motivo: 'sem venda nos 90 dias',
            }
          else {
            const dias = saldo / media
            let sit = 'sem_parametro'
            if (horizonte !== null && dias < horizonte) sit = 'ruptura_prevista'
            else if (minimo !== null && saldo < minimo) sit = 'abaixo_do_minimo'
            else if (horizonte !== null || minimo !== null) sit = 'ok'
            res = {
              media_diaria: r3(media),
              dias: Math.round(dias * 10) / 10,
              situacao: sit,
              motivo: null,
            }
          }
        }
      } else {
        res = {
          media_diaria: null,
          dias: null,
          situacao: 'sem_dado',
          motivo: 'sem venda nos 90 dias e sem compra registrada',
        }
      }
      if (args.abaixo_de_dias !== undefined && args.abaixo_de_dias !== null) {
        const lim = Number(args.abaixo_de_dias)
        if (isFinite(lim) && !(res.dias !== null && res.dias < lim)) continue
      }
      lista.push({
        codigo: x.codigo || null,
        descricao: x.descricao || null,
        familia: fam,
        tipo: t,
        unidade: x.unidade || null,
        saldo: saldo,
        media_diaria: res.media_diaria,
        dias: res.dias,
        prazo_reposicao:
          t === 'acabado' ? horizonte : efetivoAlerta(x.codigo, x.pid, 'prazoFornecedorDias'),
        situacao: res.situacao,
        motivo: res.motivo,
      })
    }
    lista.sort((a, b) =>
      a.dias === null ? (b.dias === null ? 0 : 1) : b.dias === null ? -1 : a.dias - b.dias,
    )
    lac.push(
      'acabado/insumo classificado pelo uso (vendido nos 90 dias / comprado); o catálogo não traz o tipo',
    )
    return saida(
      'estoque e vendas dos 90 dias lidos do Omie',
      v.periodo ? v.periodo.de + ' a ' + v.periodo.ate : 'últimos 90 dias',
      est.meta.ultimo_sucesso,
      lac,
      paginar(lista, args),
      {
        regra:
          'dias = saldo ÷ média diária de venda dos 90 dias; classificação só com parâmetro aprovado',
      },
    )
  }

  LEITURA.cadastro_faltante = (args) => {
    const mp = meta('omie', 'produtos')
    const me = meta('omie', 'estoque')
    const incompleto = (motivo) =>
      saida(
        'catálogo e estoque lidos do Omie',
        'situação atual',
        null,
        ['catálogo incompleto: ' + motivo],
        paginar([], args),
        {
          situacao: 'catalogo_incompleto',
        },
      )
    if (!mp || !mp.lote_ativo) return incompleto('catalogo_sem_lote_ativo')
    if (!me || !me.lote_ativo) return incompleto('estoque_sem_lote_ativo')
    let exec = null
    try {
      const lt = $app.findRecordById('pcp_lotes', mp.lote_ativo)
      if (lt.getString('execucao'))
        exec = $app.findRecordById('pcp_execucoes', lt.getString('execucao'))
    } catch (_) {}
    if (
      !exec ||
      exec.getString('recurso') !== 'produtos_dirigido' ||
      exec.getString('estado') !== 'concluida'
    )
      return incompleto('catalogo_nao_lido_por_inteiro')
    const cat = catalogo().porCodigo
    const visto = {}
    const lista = []
    for (const it of itensLote(me) || []) {
      const c = norm(it.codigo)
      if (!c || cat[c] || visto[c]) continue
      visto[c] = true
      lista.push({
        codigo: it.codigo,
        descricao: it.descricao || null,
        falta: 'cadastro no Omie (aparece no estoque, não no catálogo)',
      })
    }
    return saida(
      'catálogo e estoque lidos do Omie',
      'situação atual',
      mp.ultimo_sucesso,
      ['fichas técnicas e pedidos ainda sem leitura guardada para esta conferência'],
      paginar(lista, args),
      {
        situacao: 'ok',
      },
    )
  }

  LEITURA.vendas_semanais = (args) => {
    const v = vendas(args.incluir_remessa === true)
    const lac = [avisoFonte(v.meta, 'vendas dos 90 dias')]
    const semanas = num(args.semanas, 13, 1, 52)
    if (semanas > 13) lac.push('o histórico semanal cobre só o lote dos 90 dias (até 13 semanas)')
    if (!args.incluir_remessa) lac.push('remessa (CFOP x.949) fora das vendas')
    if (!v.com_cfop) lac.push('lote dos 90 dias sem CFOP: a remessa não pôde ser separada')
    const cat = catalogo()
    const por = {}
    for (const l of v.linhas) {
      const c = cat.porId[l.produto_id] || {}
      if (!contem(String(c.codigo || '') + ' ' + String(c.descricao || ''), args.produto)) continue
      const fam = familiaDe(c.codigo, l.produto_id)
      if (args.familia && !contem(fam, args.familia)) continue
      const s = l.data ? semanaIso(l.data) : null
      const k = l.produto_id + '|' + l.unidade
      const x =
        por[k] ||
        (por[k] = {
          codigo: c.codigo || null,
          descricao: c.descricao || null,
          familia: fam,
          unidade: l.unidade,
          total: 0,
          semanas: {},
        })
      x.total += l.quantidade
      const sk = s ? s.semana : 'sem data'
      x.semanas[sk] = r3((x.semanas[sk] || 0) + l.quantidade)
    }
    const lista = Object.keys(por)
      .map((k) => {
        const x = por[k]
        const sem = Object.keys(x.semanas).sort().slice(-semanas)
        return {
          codigo: x.codigo,
          descricao: x.descricao,
          familia: x.familia,
          unidade: x.unidade,
          total_90d: r3(x.total),
          por_semana: sem.map((s) => ({ semana: s, quantidade: x.semanas[s] })),
        }
      })
      .sort((a, b) => b.total_90d - a.total_90d)
    return saida(
      'pedidos faturados ou autorizados lidos do Omie (90 dias)',
      v.periodo ? v.periodo.de + ' a ' + v.periodo.ate : 'últimos 90 dias',
      v.meta ? v.meta.ultimo_sucesso : null,
      lac,
      paginar(lista, args),
      {},
    )
  }

  LEITURA.previsao_referencia = (args) => {
    const v = vendas(false)
    const horizonte = num(args.horizonte_dias, 7, 1, 90)
    const lac = [
      avisoFonte(v.meta, 'vendas dos 90 dias'),
      'margem não aprovada',
      'pedidos firmes no horizonte: fonte ainda não ligada',
    ]
    const cat = catalogo()
    const vend = vendido90(v)
    const lista = []
    for (const pid of Object.keys(vend)) {
      const c = cat.porId[pid] || {}
      if (!contem(String(c.codigo || '') + ' ' + String(c.descricao || ''), args.produto)) continue
      const fam = familiaDe(c.codigo, pid)
      if (args.familia && !contem(fam, args.familia)) continue
      for (const u of Object.keys(vend[pid])) {
        const media = vend[pid][u] / 90
        lista.push({
          codigo: c.codigo || null,
          descricao: c.descricao || null,
          familia: fam,
          unidade: u,
          media_diaria: r3(media),
          projecao: r3(media * horizonte),
          margem: null,
          pedidos_firmes: null,
          demanda_alvo: null,
        })
      }
    }
    lista.sort((a, b) => b.projecao - a.projecao)
    return saida(
      'vendas dos 90 dias lidas do Omie (método baseline90-v1)',
      v.periodo ? v.periodo.de + ' a ' + v.periodo.ate : 'últimos 90 dias',
      v.meta ? v.meta.ultimo_sucesso : null,
      lac,
      paginar(lista, args),
      { horizonte_dias: horizonte, rotulo: 'referência; não é programação', remessa: 'fora' },
    )
  }

  LEITURA.erro_previsao = (args) => {
    const semanas = num(args.semanas, 4, 1, 13)
    const regs = $app.findRecordsByFilter('pcp_previsoes_semana', '', '-semana', 5000, 0)
    if (regs.length === 0)
      return saida(
        'previsões gravadas toda segunda × vendas lidas do Omie',
        null,
        null,
        ['nenhuma previsão gravada ainda: o registro começa na primeira segunda depois de ligado'],
        null,
        {
          situacao: 'sem_dado',
        },
      )
    const v = vendas(false)
    const hoje = hojeSP()
    const semanasReg = []
    for (const r of regs)
      if (semanasReg.indexOf(r.getString('semana')) === -1) semanasReg.push(r.getString('semana'))
    // vendido por semana, produto e unidade
    const vendSem = {}
    const volume = {}
    for (const l of v.linhas) {
      const s = l.data ? semanaIso(l.data) : null
      if (!s) continue
      const k = s.semana + '|' + l.produto_id + '|' + l.unidade
      vendSem[k] = (vendSem[k] || 0) + l.quantidade
      volume[l.produto_id] = (volume[l.produto_id] || 0) + l.quantidade
    }
    // produtos A: 80% do volume
    const ordem = Object.keys(volume).sort((a, b) => volume[b] - volume[a])
    const totalVol = ordem.reduce((s, p) => s + volume[p], 0)
    const A = {}
    let acum = 0
    for (const p of ordem) {
      if (totalVol <= 0 || acum / totalVol >= 0.8) break
      A[p] = true
      acum += volume[p]
    }
    const fechadas = []
    for (const s of semanasReg) {
      const reg = regs.find((r) => r.getString('semana') === s)
      const seg = reg ? semanaIso(reg.getString('gerado_em').slice(0, 10)) : null
      const segunda = seg ? seg.segunda : null
      if (!segunda) continue
      const domingo = new Date(diaNum(segunda) * 86400000 + 6 * 86400000).toISOString().slice(0, 10)
      if (domingo >= hoje) continue
      fechadas.push({ semana: s, segunda: segunda, domingo: domingo })
    }
    const usar = fechadas.slice(0, semanas)
    const linhas = []
    const porSemana = []
    const cat = catalogo()
    for (const w of usar) {
      const cobre =
        v.periodo &&
        v.periodo.de &&
        v.periodo.ate &&
        w.segunda >= v.periodo.de &&
        w.domingo <= v.periodo.ate
      const ls = []
      for (const r of regs) {
        if (r.getString('semana') !== w.semana) continue
        const pid = r.getString('produto')
        if (!A[pid]) continue
        const k = w.semana + '|' + pid + '|' + r.getString('unidade')
        const c = cat.porId[pid] || {}
        ls.push({
          produto: pid,
          codigo: r.getString('codigo') || c.codigo || null,
          familia: familiaDe(c.codigo, pid),
          previsto: Number(r.get('projecao_7d')),
          vendido: cobre ? r3(vendSem[k] || 0) : null,
        })
      }
      for (const l of ls) linhas.push(l)
      porSemana.push({ semana: w.semana, linhas: ls.length, vendas_cobrem_a_semana: !!cobre })
    }
    const calc = (ls) => {
      let ab = 0
      let so = 0
      let ve = 0
      let n = 0
      for (const l of ls) {
        if (l.previsto === null || l.vendido === null) continue
        ab += Math.abs(l.previsto - l.vendido)
        so += l.previsto - l.vendido
        ve += l.vendido
        n++
      }
      return n === 0 || ve <= 0
        ? { wape: null, vies: null, linhas: n }
        : { wape: r3(ab / ve), vies: r3(so / ve), linhas: n }
    }
    const fams = {}
    for (const l of linhas)
      (fams[l.familia || 'sem família'] = fams[l.familia || 'sem família'] || []).push(l)
    const maiores = linhas
      .filter((l) => l.vendido !== null)
      .map((l) => ({
        codigo: l.codigo,
        familia: l.familia,
        previsto: l.previsto,
        vendido: l.vendido,
        desvio: r3(l.previsto - l.vendido),
      }))
      .sort((a, b) => Math.abs(b.desvio) - Math.abs(a.desvio))
      .slice(0, 5)
    const total = calc(linhas)
    const lac = []
    if (usar.length < 4)
      lac.push('menos de 4 semanas fechadas registradas: sem linha de base ainda')
    if (linhas.some((l) => l.vendido === null))
      lac.push('semanas fora do período das vendas lidas ficam sem dado')
    return saida(
      'previsões gravadas toda segunda × vendas lidas do Omie',
      usar.length ? usar[usar.length - 1].segunda + ' a ' + usar[0].domingo : null,
      v.meta ? v.meta.ultimo_sucesso : null,
      lac,
      null,
      {
        produtos_a: Object.keys(A).length,
        wape: total.wape,
        vies: total.vies,
        linhas_usadas: total.linhas,
        por_familia: Object.keys(fams)
          .sort()
          .map((f) => {
            const x = calc(fams[f])
            return { familia: f, wape: x.wape, vies: x.vies, linhas: x.linhas }
          }),
        por_semana: porSemana,
        maiores_desvios: maiores,
        regra:
          'WAPE = soma de |previsto − vendido| ÷ soma do vendido; viés = soma de (previsto − vendido) ÷ soma do vendido; só produtos A (80% do volume)',
      },
    )
  }

  LEITURA.parametros_estado = () => {
    const pp = paramProducao()
    const pa = paramAlerta()
    const faltas = []
    if (!pp)
      faltas.push({
        campo: 'parâmetros de produção',
        efeito: 'programação real, sugestões e classificação de cobertura dos acabados',
      })
    else {
      const p = pp.p || {}
      if (p.capacidade_padrao === null || p.capacidade_padrao === undefined)
        faltas.push({ campo: 'capacidade padrão', efeito: 'programação limitada pela capacidade' })
      if (p.lote_multiplo === null || p.lote_multiplo === undefined)
        faltas.push({ campo: 'lote ou múltiplo', efeito: 'arredondamento das sugestões' })
      if (p.horizonte_dias === null || p.horizonte_dias === undefined)
        faltas.push({
          campo: 'horizonte de produção',
          efeito: 'classificação de cobertura dos acabados',
        })
      if (!Array.isArray(p.recursos) || p.recursos.length === 0)
        faltas.push({ campo: 'recursos e dias de produção', efeito: 'calendário da programação' })
    }
    if (!pa)
      faltas.push({
        campo: 'parâmetros de alerta',
        efeito: 'nenhum alerta é calculado; estoque mínimo e prazos ausentes',
      })
    faltas.push({
      campo: 'margem sobre a média',
      efeito: 'a previsão de referência sai sem margem (não há campo de margem nos parâmetros)',
    })
    let saz = null
    try {
      const s = $app.findRecordsByFilter('pcp_regra_sazonalidade', '', '-versao', 1, 0)
      if (s.length > 0)
        saz = {
          versao: Number(s[0].get('versao')),
          ciclos_minimos: Number(s[0].get('ciclos_minimos')),
          aprovado_em: s[0].getString('aprovado_em'),
        }
    } catch (_) {}
    if (!saz)
      faltas.push({
        campo: 'regra de sazonalidade',
        efeito: 'sazonalidade fica como "histórico insuficiente"',
      })
    let lacunasAlerta = 0
    try {
      lacunasAlerta = $app.findRecordsByFilter('pcp_alertas_lacunas', '', '', 5000, 0).length
    } catch (_) {}
    return saida(
      'parâmetros aprovados no sistema',
      'versão vigente',
      pp ? pp.aprovado_em : null,
      [],
      null,
      {
        producao: pp ? { versao: pp.versao, aprovado_em: pp.aprovado_em, parametros: pp.p } : null,
        alerta: pa
          ? {
              versao: pa.versao,
              itens: (pa.doc.itens || []).length,
              lacunas_registradas: lacunasAlerta,
            }
          : null,
        sazonalidade: saz,
        faltas: faltas,
      },
    )
  }

  LEITURA.sugestoes_estado = (args) => {
    const pp = paramProducao()
    const motivos = []
    if (!pp) motivos.push('parâmetros do PCP não aprovados')
    motivos.push('o método baseline90-v1 ainda não foi aprovado como regra da empresa')
    motivos.push(
      'o cálculo real das sugestões ainda não roda no servidor; a tela Sugestões mostra demonstração',
    )
    return saida('tela Sugestões e parâmetros do sistema', 'situação atual', null, [], null, {
      tipo: String(args.tipo || 'producao'),
      estado: 'demonstracao',
      calculadas: null,
      bloqueadas: null,
      motivos: motivos,
      alternativa: 'previsao_referencia (referência, não programação)',
    })
  }

  LEITURA.programacao_atual = (args) => {
    const progs = $app.findRecordsByFilter('pcp_programacoes', '', '-versao', 1, 0)
    if (progs.length === 0)
      return saida(
        'programação publicada no sistema',
        null,
        null,
        ['nenhuma programação publicada no servidor'],
        paginar([], args),
        {},
      )
    const p = progs[0]
    let linhas = []
    try {
      linhas = JSON.parse(p.getString('linhas') || '[]') || []
    } catch (_) {}
    if (args.semana) {
      linhas = linhas.filter((l) => {
        const d = paraIso(l.data || l.dia || '')
        const s = d ? semanaIso(d) : null
        return s ? s.semana === String(args.semana) : true
      })
    }
    return saida(
      'programação publicada no sistema',
      'versão ' + Number(p.get('versao')),
      p.getString('publicada_em'),
      [],
      paginar(linhas, args),
      {
        versao: Number(p.get('versao')),
        publicada_por: primeiroNome(p.getString('publicada_por')),
        publicada_em: p.getString('publicada_em'),
      },
    )
  }

  LEITURA.producao_estado = (args) => {
    const dias = num(args.periodo_dias, 7, 1, 90)
    const desde = new Date(Date.now() - dias * 86400000).toISOString().replace('T', ' ')
    const porOp = {}
    const op = (id) =>
      porOp[id] ||
      (porOp[id] = { op_id: id, apontado: {}, conferido: {}, aprovacao: null, ordem_omie: null })
    for (const a of $app.findRecordsByFilter(
      'pcp_apontamentos',
      'created >= {:d}',
      'created',
      5000,
      0,
      { d: desde },
    )) {
      const x = op(a.getString('op_id'))
      const k = a.getString('tipo') + ' (' + a.getString('unidade') + ')'
      x.apontado[k] = r3((x.apontado[k] || 0) + Number(a.get('quantidade') || 0))
    }
    for (const c of $app.findRecordsByFilter(
      'pcp_conferencias_op',
      'created >= {:d}',
      'created',
      5000,
      0,
      { d: desde },
    )) {
      const x = op(c.getString('op_id'))
      const k = c.getString('etapa') + ' (' + c.getString('unidade') + ')'
      x.conferido[k] = r3((x.conferido[k] || 0) + Number(c.get('quantidade') || 0))
    }
    for (const a of $app.findRecordsByFilter(
      'pcp_aprovacoes_consolidacao',
      'created >= {:d}',
      '-created',
      2000,
      0,
      { d: desde },
    )) {
      const x = op(a.getString('op_id'))
      if (!x.aprovacao)
        x.aprovacao = {
          estado: a.getString('estado'),
          quantidade_final: Number(a.get('quantidade_final')),
        }
    }
    for (const t of $app.findRecordsByFilter(
      'pcp_transacoes_omie',
      'created >= {:d}',
      '-created',
      2000,
      0,
      { d: desde },
    )) {
      const x = op(t.getString('op_id'))
      if (!x.ordem_omie) x.ordem_omie = t.getString('estado')
    }
    const lista = Object.keys(porOp).map((k) => porOp[k])
    const lac = ['diferença entre apontado e conferido é diferença sem causa, não perda']
    if (lista.length === 0)
      lac.push('sem apontamentos no período (sem programação real publicada?)')
    return saida(
      'apontamentos, conferências e aprovações do sistema',
      'últimos ' + dias + ' dias',
      agoraIso(),
      lac,
      paginar(lista, args),
      {},
    )
  }

  LEITURA.compras_abertas = (args) => {
    const lista = []
    for (const r of $app.findRecordsByFilter('pcp_requisicoes', '', '-created', 500, 0)) {
      const est = r.getString('estado')
      if (args.estado && est !== String(args.estado)) continue
      if (args.fornecedor && !contem(r.getString('fornecedor'), args.fornecedor)) continue
      let itens = []
      try {
        itens = JSON.parse(r.getString('itens') || '[]') || []
      } catch (_) {}
      let cot = 0
      try {
        cot = $app.findRecordsByFilter('pcp_cotacoes', 'requisicao = {:r}', '', 200, 0, {
          r: r.id,
        }).length
      } catch (_) {}
      lista.push({
        id: r.id,
        fornecedor: r.getString('fornecedor'),
        estado: est,
        itens: itens.map((i) => ({
          item: i.item,
          quantidade_estoque: i.quantidadeEstoque,
          unidade: i.unidadeEstoque,
        })),
        data_necessaria: r.getString('data_necessaria') || null,
        emergencial: r.getBool('emergencial'),
        cotacoes: cot,
      })
    }
    let alcadasReais = 0
    try {
      alcadasReais = $app.findRecordsByFilter(
        'pcp_alcadas',
        'demonstracao = false',
        '',
        100,
        0,
      ).length
    } catch (_) {}
    const lac =
      alcadasReais === 0 ? ['alçadas de aprovação reais não informadas: aprovação real parada'] : []
    return saida(
      'requisições, cotações e aprovações do sistema',
      'situação atual (últimas 500 requisições)',
      agoraIso(),
      lac,
      paginar(lista, args),
      {},
    )
  }

  LEITURA.entregas_compra = (args) => {
    const hoje = hojeSP()
    const lista = []
    let ultima = ''
    for (const l of $app.findRecordsByFilter('pcp_entregas_compra', '', 'data_prevista', 5000, 0)) {
      const pedida = Number(l.get('quantidade_pedida') || 0)
      const recebida = Number(l.get('quantidade_recebida') || 0)
      const restante = Math.max(0, r3(pedida - recebida))
      const prev = l.getString('data_prevista') || null
      const canc = l.getBool('cancelado')
      const atraso =
        prev && !canc && restante > 0 && prev < hoje ? Math.max(0, diaNum(hoje) - diaNum(prev)) : 0
      if (l.getString('lido_em') > ultima) ultima = l.getString('lido_em')
      if (canc || restante <= 0) continue
      if (args.atrasadas_apenas === true && atraso <= 0) continue
      if (args.fornecedor && !contem(l.getString('fornecedor'), args.fornecedor)) continue
      const c = catalogo().porId[l.getString('produto_id')] || {}
      lista.push({
        numero: l.getString('numero') || null,
        fornecedor: l.getString('fornecedor') || null,
        codigo: c.codigo || null,
        descricao: c.descricao || null,
        unidade: l.getString('unidade') || null,
        restante: restante,
        data_prevista: prev,
        dias_atraso: atraso,
      })
    }
    lista.sort((a, b) => b.dias_atraso - a.dias_atraso)
    return saida(
      'pedidos de compra lidos do Omie',
      'situação em ' + hoje,
      ultima || null,
      [],
      paginar(lista, args),
      {},
    )
  }

  LEITURA.historico_precos = (args) => {
    const meses = num(args.meses, 6, 1, 36)
    const desde = new Date(Date.now() - meses * 31 * 86400000).toISOString().slice(0, 10)
    const grupos = {}
    for (const r of $app.findRecordsByFilter(
      'pcp_precos_compra',
      'cancelado = false',
      '-created',
      5000,
      0,
    )) {
      const cls = r.getString('classificacao_compras')
      if (/frete|servi|n\/?d/i.test(cls)) continue
      const data = paraIso(r.getString('data'))
      if (data && data < desde) continue
      const c = catalogo().porId[r.getString('produto_id')] || {}
      if (
        args.insumo &&
        !contem(
          String(c.codigo || '') +
            ' ' +
            String(c.descricao || '') +
            ' ' +
            r.getString('produto_id'),
          args.insumo,
        )
      )
        continue
      if (args.fornecedor && !contem(r.getString('fornecedor'), args.fornecedor)) continue
      const k =
        r.getString('produto_id') +
        '|' +
        r.getString('fornecedor') +
        '|' +
        r.getString('unidade_compra')
      const g =
        grupos[k] ||
        (grupos[k] = {
          codigo: c.codigo || null,
          descricao: c.descricao || null,
          fornecedor: r.getString('fornecedor'),
          unidade_compra: r.getString('unidade_compra'),
          precos: [],
        })
      g.precos.push({ data: data, preco: Number(r.get('preco_unitario')) })
    }
    const lista = Object.keys(grupos).map((k) => {
      const g = grupos[k]
      g.precos.sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')))
      const vals = g.precos.map((p) => p.preco).filter((n) => isFinite(n))
      const media = vals.length ? vals.reduce((s, n) => s + n, 0) / vals.length : null
      const ultimo = g.precos[0]
      return {
        codigo: g.codigo,
        descricao: g.descricao,
        fornecedor: g.fornecedor,
        unidade_compra: g.unidade_compra,
        ultimo_preco: ultimo ? ultimo.preco : null,
        ultima_data: ultimo ? ultimo.data : null,
        media: media === null ? null : r3(media),
        variacao_pct:
          media && ultimo ? Math.round(((ultimo.preco - media) / media) * 1000) / 10 : null,
        compras: vals.length,
      }
    })
    return saida(
      'pedidos de compra lidos do Omie',
      'últimos ' + meses + ' meses',
      agoraIso(),
      [
        'preço na unidade de compra; conversão para a unidade de estoque só com fator confirmado (não aplicada aqui)',
        'frete, serviço e N/D fora do histórico',
      ],
      paginar(lista, args),
      {},
    )
  }

  LEITURA.necessidade_insumos = (args) => {
    const est = posicaoEstoque()
    const comp = comprados()
    const porInsumo = {}
    for (const it of est.itens || []) {
      const pid = String(it.produto_id || '')
      if (!comp[pid]) continue
      const k = pid + '|' + String(it.unidade || '').toUpperCase()
      const x =
        porInsumo[k] ||
        (porInsumo[k] = {
          pid: pid,
          codigo: it.codigo,
          descricao: it.descricao,
          unidade: String(it.unidade || '').toUpperCase(),
          saldo: 0,
          ausente: false,
          a_receber: 0,
        })
      if (it.saldo === null || it.saldo === undefined) x.ausente = true
      else x.saldo += Number(it.saldo)
    }
    for (const l of $app.findRecordsByFilter(
      'pcp_entregas_compra',
      'cancelado = false',
      '',
      5000,
      0,
    )) {
      const k = l.getString('produto_id') + '|' + String(l.getString('unidade') || '').toUpperCase()
      if (porInsumo[k])
        porInsumo[k].a_receber += Math.max(
          0,
          Number(l.get('quantidade_pedida') || 0) - Number(l.get('quantidade_recebida') || 0),
        )
    }
    const lista = Object.keys(porInsumo).map((k) => {
      const x = porInsumo[k]
      return {
        codigo: x.codigo || null,
        descricao: x.descricao || null,
        unidade: x.unidade,
        saldo: x.ausente ? null : r3(x.saldo),
        a_receber: r3(x.a_receber),
        consumo_previsto: null,
      }
    })
    return saida(
      'estoque e pedidos de compra lidos do Omie',
      'situação atual',
      est.meta ? est.meta.ultimo_sucesso : null,
      [
        avisoFonte(est.meta, 'estoque'),
        'consumo previsto de insumo: fonte ainda não ligada (as fichas técnicas não têm leitura guardada)',
        'insumo identificado pelo uso (tem compra registrada); o catálogo não traz o tipo',
      ],
      paginar(lista, args),
      { horizonte_dias: num(args.horizonte_dias, 7, 1, 90) },
    )
  }

  LEITURA.recebimentos_pendentes = () => {
    const com = []
    for (const r of $app.findRecordsByFilter('pcp_recebimentos', '', '-created', 200, 0)) {
      let dif = []
      try {
        dif = JSON.parse(r.getString('diferencas') || '[]') || []
      } catch (_) {}
      if (Array.isArray(dif) && dif.length > 0)
        com.push({
          chave: r.getString('chave'),
          fornecedor: r.getString('fornecedor'),
          data: r.getString('data'),
          diferencas: dif.length,
        })
    }
    const antecipadas = []
    for (const p of $app.findRecordsByFilter(
      'pcp_parcelas_compra',
      'pago_antecipado = true',
      '-created',
      200,
      0,
    ))
      antecipadas.push({
        pedido: p.getString('pedido'),
        numero: Number(p.get('numero')),
        vencimento: p.getString('vencimento'),
      })
    const excecoes = []
    for (const x of $app.findRecordsByFilter(
      'pcp_excecoes_compra',
      "estado = 'aberta'",
      '-created',
      200,
      0,
    ))
      excecoes.push({
        item: x.getString('item'),
        documento: x.getString('documento'),
        motivo: x.getString('motivo'),
      })
    return saida(
      'recebimentos, parcelas e exceções do sistema',
      'situação atual',
      agoraIso(),
      [
        'notas de entrada: origem ainda não definida; a pré-conferência só usa nota de demonstração',
      ],
      null,
      {
        recebimentos_com_diferenca: com,
        parcelas_pagas_antecipado: antecipadas,
        excecoes_abertas: excecoes,
      },
    )
  }

  LEITURA.pedidos_fila = (args) => {
    const lista = []
    for (const r of $app.findRecordsByFilter('pcp_preparacao_pedido', '', '-updated', 2000, 0)) {
      const liberado = r.getString('liberacao_hash') !== ''
      const apto = !liberado && r.getString('apto_hash') !== ''
      const faltas = []
      if (!liberado && !r.getString('frete_modalidade')) faltas.push('frete')
      if (!liberado && !(Number(r.get('volumes_quantidade') || 0) > 0)) faltas.push('volumes')
      const estado = liberado ? 'liberado' : apto ? 'apto' : 'bloqueado'
      if (args.estado && estado !== String(args.estado)) continue
      lista.push({
        pedido_id: r.getString('pedido_id'),
        estado: estado,
        faltas: faltas,
        atualizado: r.getString('updated'),
      })
    }
    return saida(
      'preparação de pedidos do sistema',
      'situação atual',
      agoraIso(),
      [
        'só pedidos que já tiveram frete, volumes ou liberação registrados',
        'motivos de unidade, tabela de preço e conferência são calculados na tela Preparação e ainda não são expostos aqui',
      ],
      paginar(lista, args),
      {},
    )
  }

  LEITURA.pedidos_parados = (args) => {
    const horas = num(args.horas, 24, 1, 720)
    const lista = []
    for (const r of $app.findRecordsByFilter('pcp_pedidos_manuais', '', 'created', 2000, 0)) {
      const est = r.getString('estado')
      if (['registrado', 'duplicata', 'falhou_sem_efeito'].indexOf(est) === -1) continue
      const h = horasDesde(r.getString('created'))
      if (h === null || h < horas) continue
      lista.push({
        pedido_id: r.getString('pedido_id'),
        estado: est,
        horas_parado: h,
        possivel_duplicata_de: r.getString('duplicata_com') || null,
        motivo: r.getString('motivo') || null,
        criado_por: primeiroNome(r.getString('criado_por')),
      })
    }
    lista.sort((a, b) => b.horas_parado - a.horas_parado)
    return saida(
      'pedidos manuais do sistema',
      'parados há ' + horas + ' h ou mais',
      agoraIso(),
      [],
      paginar(lista, args),
      {},
    )
  }

  LEITURA.intencao_loja_online = (args) => {
    const mn = meta('nuvemshop', 'pedidos')
    const arr = itensLote(mn)
    if (!arr)
      return saida(
        'pedidos da loja on-line (Nuvemshop)',
        null,
        null,
        ['loja on-line: sem leitura guardada'],
        paginar([], args),
        {},
      )
    const mo = meta('omie', 'pedidos')
    const vinc = {}
    for (const p of itensLote(mo) || []) {
      const ref = String((p.cabecalho || {}).codigo_pedido_integracao || '').trim()
      if (ref) vinc[ref] = (vinc[ref] || 0) + 1
    }
    const classes = {
      vinculado_omie: 0,
      pendente_pagamento: 0,
      pago_sem_vinculo: 0,
      cancelado: 0,
      conflito: 0,
      status_nao_mapeado: 0,
    }
    const pend = []
    for (const it of arr) {
      const pid = String(it.pedido_id || '')
      const numr = String(it.numero || '')
      const v = vinc[pid] || vinc[numr] || 0
      if (it.status === 'cancelled') classes.cancelado++
      else if (v > 1) classes.conflito++
      else if (v === 1) classes.vinculado_omie++
      else if (it.pagamento === 'paid') classes.pago_sem_vinculo++
      else if (it.pagamento === 'pending' || it.pagamento === 'authorized') {
        classes.pendente_pagamento++
        pend.push({
          numero: numr,
          criado_em: it.criado_em || null,
          total: it.total === undefined ? null : it.total,
        })
      } else classes.status_nao_mapeado++
    }
    return saida(
      'pedidos da loja on-line (Nuvemshop)',
      'situação atual',
      mn.ultimo_sucesso,
      [avisoFonte(mn, 'loja on-line'), 'intenção de compra NÃO entra na demanda confirmada'],
      paginar(pend, args),
      {
        contagem: classes,
      },
    )
  }

  const AREA_ALERTA = {
    estoque: 'planejamento',
    producao: 'planejamento',
    divergencia: 'planejamento',
    compra: 'compras',
    preco: 'compras',
    pedido: 'faturamento',
  }
  LEITURA.alertas_abertos = (args) => {
    const lista = []
    for (const a of $app.findRecordsByFilter(
      'pcp_alertas',
      "estado != 'tratado'",
      '-atualizado_em',
      2000,
      0,
    )) {
      if (args.area && AREA_ALERTA[a.getString('tipo')] !== String(args.area)) continue
      if (args.gravidade && a.getString('gravidade') !== String(args.gravidade)) continue
      let valores = null
      try {
        valores = JSON.parse(a.getString('valores') || 'null')
      } catch (_) {}
      lista.push({
        id: a.id,
        tipo: a.getString('tipo'),
        area: AREA_ALERTA[a.getString('tipo')] || null,
        item: a.getString('item'),
        regra: a.getString('regra'),
        gravidade: a.getString('gravidade'),
        estado: a.getString('estado'),
        valores: valores,
        idade_horas: horasDesde(a.getString('aberto_em')),
        fonte_desatualizada: a.getBool('fonte_desatualizada'),
      })
    }
    return saida(
      'alertas do sistema',
      'abertos e em análise',
      agoraIso(),
      ['responsável por área ainda não definido; hoje quem trata é quem tem a ação tratar_alerta'],
      paginar(lista, args),
      {},
    )
  }

  LEITURA.alertas_historico = (args) => {
    const dias = num(args.periodo_dias, 7, 1, 120)
    const desde = new Date(Date.now() - dias * 86400000).toISOString().replace('T', ' ')
    const gerados = {}
    let tratados = 0
    for (const a of $app.findRecordsByFilter('pcp_alertas', 'aberto_em >= {:d}', '', 5000, 0, {
      d: desde,
    })) {
      gerados[a.getString('gravidade') || 'sem_gravidade'] =
        (gerados[a.getString('gravidade') || 'sem_gravidade'] || 0) + 1
      if (a.getString('estado') === 'tratado') tratados++
    }
    const eventos = {}
    for (const h of $app.findRecordsByFilter('pcp_alertas_historico', 'em >= {:d}', '', 10000, 0, {
      d: desde,
    }))
      eventos[h.getString('evento')] = (eventos[h.getString('evento')] || 0) + 1
    let lac = 0
    try {
      lac = $app.findRecordsByFilter('pcp_alertas_lacunas', '', '', 5000, 0).length
    } catch (_) {}
    return saida(
      'alertas e histórico de tratamento do sistema',
      'últimos ' + dias + ' dias',
      agoraIso(),
      [],
      null,
      {
        gerados_por_gravidade: gerados,
        tratados: tratados,
        eventos: eventos,
        lacunas_de_parametro: lac,
      },
    )
  }

  LEITURA.loop_medicao = (args) => {
    const loop = String(args.loop || 'LOOP-01').toUpperCase()
    if (loop === 'LOOP-03')
      return saida(
        'loops do sistema',
        null,
        null,
        ['LOOP-03 ainda não existe no sistema (candidato); use erro_previsao'],
        null,
        { loop: loop, estado: 'nao_configurado' },
      )
    let cfg = null
    try {
      const c = $app.findFirstRecordByFilter('pcp_loop_config', 'loop = {:l}', { l: loop })
      cfg = {
        ligado: c.getBool('ativo'),
        baseline_pct: c.get('baseline_pct'),
        baseline_definida: c.getBool('baseline_definida'),
        alvo_pct: c.get('alvo_pct'),
        janela_dias: c.get('janela_dias'),
        validador: primeiroNome(c.getString('validador')),
      }
    } catch (_) {}
    const filtro = args.ciclo ? 'loop = {:l} && ciclo_inicio = {:c}' : 'loop = {:l}'
    const med = $app
      .findRecordsByFilter('pcp_loop_medicoes', filtro, '-ciclo_inicio', 4, 0, {
        l: loop,
        c: String(args.ciclo || ''),
      })
      .map((m) => ({
        ciclo_inicio: m.getString('ciclo_inicio'),
        ciclo_fim: m.getString('ciclo_fim'),
        gerados: Number(m.get('gerados')),
        tratados: Number(m.get('tratados')),
        proporcao_pct: m.getBool('nao_aplicavel') ? null : m.get('proporcao_pct'),
        nao_aplicavel: m.getBool('nao_aplicavel'),
        veredito: m.getString('veredito') || null,
      }))
    const lac = []
    if (!cfg || !cfg.ligado)
      lac.push(loop + ' desligado: faltam linha de base, alvo, janela ou validador')
    return saida('loops do sistema', 'últimos ciclos', agoraIso(), lac, null, {
      loop: loop,
      config: cfg,
      medicoes: med,
    })
  }

  LEITURA.perguntas_assistente = (args) => {
    const dias = num(args.periodo_dias, 30, 1, 365)
    const desde = new Date(Date.now() - dias * 86400000).toISOString().replace('T', ' ')
    const porResultado = {}
    for (const p of $app.findRecordsByFilter(
      'pcp_assistente_perguntas',
      'created >= {:d}',
      '',
      5000,
      0,
      { d: desde },
    ))
      porResultado[p.getString('resultado')] = (porResultado[p.getString('resultado')] || 0) + 1
    const prioritarias = $app
      .findRecordsByFilter('pcp_perguntas_prioritarias', 'ativa = true', 'codigo', 100, 0)
      .map((p) => ({
        codigo: p.getString('codigo'),
        texto: p.getString('texto'),
        area: p.getString('area'),
      }))
    const revisoes = {}
    for (const r of $app.findRecordsByFilter(
      'pcp_assistente_revisoes',
      'revisado_em >= {:d}',
      '',
      5000,
      0,
      { d: desde },
    ))
      revisoes[r.getString('decisao')] = (revisoes[r.getString('decisao')] || 0) + 1
    const lac = prioritarias.length === 0 ? ['nenhuma pergunta prioritária cadastrada'] : []
    return saida(
      'perguntas ao assistente do sistema',
      'últimos ' + dias + ' dias',
      agoraIso(),
      lac,
      null,
      { por_resultado: porResultado, prioritarias: prioritarias, revisoes: revisoes },
    )
  }

  LEITURA.seguranca_resumo = () => {
    const SENSIVEIS = [
      'administrar_usuarios',
      'autorizar_escrita_omie',
      'aprovar_compra',
      'liberar_faturamento',
    ]
    const porAcao = {}
    for (const s of SENSIVEIS) porAcao[s] = []
    const teste = []
    for (const p of $app.findRecordsByFilter('pcp_perfis', '', '', 1000, 0)) {
      if (!p.getBool('ativo')) continue
      const acoes = lerLista(p.getString('acoes'))
      let nome = ''
      try {
        const u = $app.findRecordById('users', p.getString('usuario'))
        nome = primeiroNome(u.getString('name') || u.getString('email'))
      } catch (_) {}
      for (const s of SENSIVEIS) if (acoes.indexOf(s) !== -1) porAcao[s].push(nome || '(sem nome)')
      if (p.getBool('teste'))
        teste.push({
          nome: nome || '(sem nome)',
          acoes_sensiveis: SENSIVEIS.filter((s) => acoes.indexOf(s) !== -1),
        })
    }
    const chaves = $app
      .findRecordsByFilter('pcp_chaves_escrita', '', 'chave', 100, 0)
      .map((c) => ({ chave: c.getString('chave'), ligada: c.getBool('ligada') }))
    const acessos = $app
      .findRecordsByFilter('pcp_agentes_acessos', '', 'nome', 100, 0)
      .map((a) => ({
        nome: a.getString('nome'),
        ligado: a.getBool('ligado') && !a.getString('revogado_em'),
        ultimo_uso: a.getString('ultimo_uso') || null,
        dias_sem_uso: a.getString('ultimo_uso')
          ? Math.floor((horasDesde(a.getString('ultimo_uso')) || 0) / 24)
          : null,
        dono: primeiroNome(a.getString('criado_por')),
      }))
    const hist = $app
      .findRecordsByFilter('pcp_usuarios_historico', '', '-created', 30, 0)
      .map((h) => ({
        acao: h.getString('acao'),
        ator: primeiroNome(h.getString('ator')),
        alvo: primeiroNome(h.getString('alvo')),
        em: h.getString('created'),
      }))
    const contagem = {}
    for (const s of SENSIVEIS) contagem[s] = porAcao[s].length
    return saida('perfis, gravações e acessos do sistema', 'situação atual', agoraIso(), [], null, {
      acoes_sensiveis: contagem,
      quem_tem: porAcao,
      contas_de_teste_ativas: teste,
      gravacoes_omie: chaves,
      acessos_de_agentes: acessos,
      gestao_de_usuarios_recente: hist,
    })
  }

  LEITURA.propostas_minhas = (args) => {
    const filtro = args.estado ? 'acesso = {:a} && estado = {:e}' : 'acesso = {:a}'
    const lista = $app
      .findRecordsByFilter('pcp_agentes_propostas', filtro, '-created', 200, 0, {
        a: acesso.id,
        e: String(args.estado || ''),
      })
      .map((p) => ({
        id: p.id,
        tipo: p.getString('tipo'),
        chave: p.getString('chave'),
        estado: p.getString('estado'),
        decidido_por: primeiroNome(p.getString('decidido_por')),
        decidido_em: p.getString('decidido_em') || null,
        motivo_decisao: p.getString('motivo_decisao') || null,
        rascunho_ref: p.getString('rascunho_ref') || null,
      }))
    return saida('propostas deste acesso', 'todas', agoraIso(), [], paginar(lista, args), {})
  }

  // ---------- propostas ----------
  const chaveOk = (c) => {
    const s = String(c || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120)
    return s.length >= 3 ? s : null
  }
  const validarProposta = (tipo, a) => {
    const m = []
    if (!String(a.motivo || '').trim()) m.push('motivo obrigatório')
    if (!Array.isArray(a.fontes) || a.fontes.length === 0)
      m.push('fontes obrigatórias (ferramentas e período usados)')
    if (!chaveOk(a.chave)) m.push('chave obrigatória (mínimo 3 caracteres)')
    if (tipo === 'programacao') {
      if (!/^\d{4}-W\d{2}$/.test(String(a.semana || ''))) m.push('semana no formato AAAA-Www')
      if (!Array.isArray(a.linhas) || a.linhas.length === 0) m.push('linhas obrigatórias')
      else
        for (const l of a.linhas)
          if (!l || !l.produto || !(Number(l.quantidade) > 0) || !l.unidade || !l.dia) {
            m.push('cada linha precisa de dia, produto, quantidade > 0 e unidade')
            break
          }
    } else if (tipo === 'requisicao') {
      if (!String(a.insumo || '').trim()) m.push('insumo obrigatório')
      if (!(Number(a.quantidade) > 0)) m.push('quantidade maior que zero')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a.data_necessaria || '')))
        m.push('data_necessaria no formato AAAA-MM-DD')
    } else if (tipo === 'mensagem_fornecedor') {
      if (!String(a.fornecedor || '').trim()) m.push('fornecedor obrigatório')
      if (!String(a.texto || '').trim() || String(a.texto).length > 2000)
        m.push('texto obrigatório (até 2000 caracteres)')
    } else if (tipo === 'tratamento_alerta') {
      let al = null
      try {
        al = $app.findRecordById('pcp_alertas', String(a.alerta_id || ''))
      } catch (_) {}
      if (!al) m.push('alerta não encontrado')
      else if (al.getString('estado') === 'tratado') m.push('alerta já tratado')
      if (!String(a.acao_sugerida || '').trim()) m.push('acao_sugerida obrigatória')
    } else if (tipo === 'veredito_loop') {
      if (['LOOP-01', 'LOOP-02', 'LOOP-03'].indexOf(String(a.loop || '').toUpperCase()) === -1)
        m.push('loop inválido')
      if (!String(a.ciclo || '').trim()) m.push('ciclo obrigatório')
      if (
        ['atingido', 'nao_atingido', 'nao_aplicavel'].indexOf(String(a.recomendacao || '')) === -1
      )
        m.push('recomendacao: atingido, nao_atingido ou nao_aplicavel')
    }
    return m
  }
  const CAMPOS = {
    programacao: ['semana', 'linhas', 'conta'],
    requisicao: ['insumo', 'quantidade', 'unidade', 'fornecedor', 'data_necessaria', 'emergencial'],
    mensagem_fornecedor: ['fornecedor', 'pedido', 'texto'],
    tratamento_alerta: ['alerta_id', 'acao_sugerida'],
    veredito_loop: ['loop', 'ciclo', 'medida', 'recomendacao'],
  }
  const propor = (ferramenta, a) => {
    const tipo = TIPO_PROPOSTA[ferramenta]
    const motivos = validarProposta(tipo, a)
    if (motivos.length > 0) return { erro: 'dados_invalidos', motivos: motivos }
    const chave = chaveOk(a.chave)
    const conteudo = {}
    for (const c of CAMPOS[tipo]) if (a[c] !== undefined) conteudo[c] = a[c]
    let ex = null
    try {
      ex = $app.findFirstRecordByFilter('pcp_agentes_propostas', 'acesso = {:a} && chave = {:c}', {
        a: acesso.id,
        c: chave,
      })
    } catch (_) {}
    if (ex && ex.getString('estado') !== 'pendente') {
      return {
        id: ex.id,
        estado: ex.getString('estado'),
        atualizada: false,
        aviso: 'proposta com esta chave já foi decidida ou expirou; use outra chave',
      }
    }
    const r = ex || new Record($app.findCollectionByNameOrId('pcp_agentes_propostas'))
    if (!ex) {
      r.set('acesso', acesso.id)
      r.set('acesso_nome', acesso.getString('nome'))
      r.set('tipo', tipo)
      r.set('chave', chave)
      r.set('estado', 'pendente')
    }
    r.set('conteudo', JSON.stringify(conteudo))
    r.set('motivo', String(a.motivo).trim().slice(0, 2000))
    r.set('fontes', JSON.stringify(a.fontes.slice(0, 20)))
    $app.save(r)
    return {
      id: r.id,
      estado: 'pendente',
      atualizada: !!ex,
      onde_decidir: 'tela Propostas dos agentes',
    }
  }

  // ---------- catálogo das ferramentas (inputSchema) ----------
  const s = (props) => ({ type: 'object', properties: props || {}, additionalProperties: false })
  const PAG = { pagina: { type: 'integer', minimum: 1 } }
  const comPag = (p) => {
    const o = {}
    for (const k of Object.keys(p || {})) o[k] = p[k]
    o.pagina = PAG.pagina
    return o
  }
  const TXT = { type: 'string' }
  const BASE_PROPOSTA = { motivo: TXT, fontes: { type: 'array', items: TXT }, chave: TXT }
  const comBase = (p) => {
    const o = {}
    for (const k of Object.keys(p)) o[k] = p[k]
    for (const k of Object.keys(BASE_PROPOSTA)) o[k] = BASE_PROPOSTA[k]
    return o
  }
  const DEF = {
    painel_resumo: [
      'Resumo do painel: estoque, pedidos, compras, produção e alertas, com origem e horário.',
      s(),
    ],
    fontes_saude: [
      'Saúde das leituras do Omie e da Nuvemshop: última leitura, idade, erro e bloqueio. Não dispara leitura.',
      s(),
    ],
    estoque_posicao: [
      'Posição de estoque por produto e local; saldo ausente vem null.',
      s(
        comPag({
          tipo: { type: 'string', enum: ['acabado', 'insumo', 'todos'] },
          produto: TXT,
          familia: TXT,
          local: TXT,
        }),
      ),
    ],
    cobertura_estoque: [
      'Dias de cobertura (saldo ÷ média diária de venda dos 90 dias), ordenados do menor ao maior; classificação só com parâmetro aprovado.',
      s(
        comPag({
          tipo: { type: 'string', enum: ['acabado', 'insumo', 'todos'] },
          familia: TXT,
          abaixo_de_dias: { type: 'number' },
        }),
      ),
    ],
    cadastro_faltante: [
      'Produtos sem cadastro no Omie (aparecem no estoque, não no catálogo).',
      s(comPag()),
    ],
    vendas_semanais: [
      'Vendas confirmadas por semana e produto (lote dos 90 dias); remessa fora por padrão.',
      s(
        comPag({
          produto: TXT,
          familia: TXT,
          semanas: { type: 'integer', minimum: 1, maximum: 52 },
          incluir_remessa: { type: 'boolean' },
        }),
      ),
    ],
    previsao_referencia: [
      'Previsão de referência (baseline90-v1): média diária, projeção do horizonte; margem e pedidos firmes null quando não aprovados/ligados. Não é programação.',
      s(
        comPag({
          produto: TXT,
          familia: TXT,
          horizonte_dias: { type: 'integer', minimum: 1, maximum: 90 },
        }),
      ),
    ],
    erro_previsao: [
      'Erro da previsão: previsto (gravado na segunda) × vendido, WAPE e viés dos produtos A, por família.',
      s({ semanas: { type: 'integer', minimum: 1, maximum: 13 }, familia: TXT }),
    ],
    parametros_estado: ['Parâmetros aprovados e o que falta, com o efeito de cada falta.', s()],
    sugestoes_estado: [
      'Se as sugestões estão em demonstração ou com dado real, e por quê.',
      s({ tipo: { type: 'string', enum: ['producao', 'compra'] } }),
    ],
    programacao_atual: [
      'Programação publicada (versão, linhas, autor pelo primeiro nome).',
      s(comPag({ semana: TXT })),
    ],
    producao_estado: [
      'Apontado × conferido × aprovado por ordem; diferença não é perda.',
      s(comPag({ periodo_dias: { type: 'integer', minimum: 1, maximum: 90 } })),
    ],
    compras_abertas: [
      'Requisições, cotações e aprovações pendentes.',
      s(comPag({ fornecedor: TXT, estado: TXT })),
    ],
    entregas_compra: [
      'Entregas de compra previstas e atrasadas.',
      s(comPag({ atrasadas_apenas: { type: 'boolean' }, fornecedor: TXT })),
    ],
    historico_precos: [
      'Histórico de preço por insumo e fornecedor, com variação contra a média.',
      s(
        comPag({
          insumo: TXT,
          fornecedor: TXT,
          meses: { type: 'integer', minimum: 1, maximum: 36 },
        }),
      ),
    ],
    necessidade_insumos: [
      'Saldo e compras a receber por insumo; consumo previsto ainda sem fonte (fichas técnicas).',
      s(comPag({ horizonte_dias: { type: 'integer', minimum: 1, maximum: 90 } })),
    ],
    recebimentos_pendentes: [
      'Recebimentos com diferença, parcelas pagas antecipado e exceções abertas.',
      s(),
    ],
    pedidos_fila: [
      'Pedidos em preparação: apto, bloqueado ou liberado, com o que falta.',
      s(comPag({ estado: { type: 'string', enum: ['apto', 'bloqueado', 'liberado'] } })),
    ],
    pedidos_parados: [
      'Pedidos manuais parados e possíveis duplicatas.',
      s(comPag({ horas: { type: 'integer', minimum: 1, maximum: 720 } })),
    ],
    intencao_loja_online: [
      'Pedidos não pagos da loja on-line, separados da demanda confirmada.',
      s(comPag()),
    ],
    alertas_abertos: [
      'Alertas abertos ou em análise, com números usados e idade.',
      s(
        comPag({
          area: { type: 'string', enum: ['planejamento', 'compras', 'faturamento'] },
          gravidade: TXT,
        }),
      ),
    ],
    alertas_historico: [
      'Gerados, tratados, eventos e lacunas no período.',
      s({ periodo_dias: { type: 'integer', minimum: 1, maximum: 120 } }),
    ],
    loop_medicao: [
      'Medida, estado e veredito dos loops.',
      s({ loop: { type: 'string', enum: ['LOOP-01', 'LOOP-02', 'LOOP-03'] }, ciclo: TXT }),
    ],
    perguntas_assistente: [
      'Perguntas ao assistente do sistema, prioritárias e revisões.',
      s({ periodo_dias: { type: 'integer', minimum: 1, maximum: 365 } }),
    ],
    seguranca_resumo: [
      'Contas com ações sensíveis (primeiro nome), contas de teste, gravações no Omie e acessos de agentes.',
      s(),
    ],
    propostas_minhas: [
      'Estado das propostas deste acesso.',
      s(
        comPag({
          estado: { type: 'string', enum: ['pendente', 'aceita', 'recusada', 'expirada'] },
        }),
      ),
    ],
    propor_programacao: [
      'Propõe uma programação da semana (vira rascunho só se o PCP aceitar).',
      {
        type: 'object',
        properties: comBase({
          semana: TXT,
          linhas: { type: 'array', items: { type: 'object' } },
          conta: TXT,
        }),
        required: ['semana', 'linhas', 'motivo', 'fontes', 'chave'],
      },
    ],
    propor_requisicao: [
      'Propõe uma requisição de compra (vira requisição em rascunho se Compras aceitar).',
      {
        type: 'object',
        properties: comBase({
          insumo: TXT,
          quantidade: { type: 'number' },
          unidade: TXT,
          fornecedor: TXT,
          data_necessaria: TXT,
          emergencial: { type: 'boolean' },
        }),
        required: ['insumo', 'quantidade', 'data_necessaria', 'motivo', 'fontes', 'chave'],
      },
    ],
    propor_mensagem_fornecedor: [
      'Propõe um texto ao fornecedor (o sistema não envia; só mostra para copiar).',
      {
        type: 'object',
        properties: comBase({ fornecedor: TXT, pedido: TXT, texto: TXT }),
        required: ['fornecedor', 'texto', 'motivo', 'fontes', 'chave'],
      },
    ],
    propor_tratamento_alerta: [
      'Propõe a ação de um alerta aberto (tratar continua sendo da pessoa).',
      {
        type: 'object',
        properties: comBase({ alerta_id: TXT, acao_sugerida: TXT }),
        required: ['alerta_id', 'acao_sugerida', 'motivo', 'fontes', 'chave'],
      },
    ],
    propor_veredito_loop: [
      'Propõe o veredito de um ciclo de loop (o validador decide).',
      {
        type: 'object',
        properties: comBase({
          loop: TXT,
          ciclo: TXT,
          medida: { type: 'number' },
          recomendacao: { type: 'string', enum: ['atingido', 'nao_atingido', 'nao_aplicavel'] },
        }),
        required: ['loop', 'ciclo', 'recomendacao', 'motivo', 'fontes', 'chave'],
      },
    ],
  }

  const auditar = (ferramenta, filtros, resultado, linhas) => {
    try {
      const r = new Record($app.findCollectionByNameOrId('pcp_agentes_chamadas'))
      r.set('acesso', acesso.id)
      r.set('ferramenta', ferramenta)
      const f = {}
      for (const k of Object.keys(filtros || {})) {
        if (['motivo', 'texto', 'linhas', 'fontes', 'conta', 'acao_sugerida'].indexOf(k) !== -1)
          continue
        f[k] = String(filtros[k]).slice(0, 80)
      }
      r.set('filtros', JSON.stringify(f))
      r.set('resultado', resultado)
      r.set('linhas', linhas || 0)
      r.set('ms', Date.now() - inicio)
      $app.save(r)
    } catch (_) {}
  }

  if (metodo === 'tools/list') {
    const tools = permitidas
      .filter((n) => !!DEF[n])
      .sort()
      .map((n) => ({ name: n, description: DEF[n][0], inputSchema: DEF[n][1] }))
    return responder({ tools: tools })
  }
  if (metodo !== 'tools/call') return erroRpc(-32601, 'método desconhecido')

  const params = body.params || {}
  const nome = String(params.name || '')
  const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
  const texto = (obj, isError) =>
    responder({ content: [{ type: 'text', text: JSON.stringify(obj) }], isError: !!isError })
  if (!DEF[nome] || permitidas.indexOf(nome) === -1) {
    auditar(nome || '(vazia)', {}, 'sem_acesso', 0)
    return texto({ erro: 'sem_acesso' }, true)
  }
  // teto por hora e por dia
  const tetoHora = Number(config.get('teto_hora_por_acesso') || 120)
  const tetoDia = Number(config.get('teto_dia_por_acesso') || 600)
  const desdeHora = new Date(Date.now() - 3600000).toISOString().replace('T', ' ')
  const desdeDia = new Date(Date.now() - 86400000).toISOString().replace('T', ' ')
  const nHora = $app.findRecordsByFilter(
    'pcp_agentes_chamadas',
    'acesso = {:a} && created >= {:d}',
    '',
    tetoHora + 1,
    0,
    { a: acesso.id, d: desdeHora },
  ).length
  const nDia =
    nHora >= tetoHora
      ? 0
      : $app.findRecordsByFilter(
          'pcp_agentes_chamadas',
          'acesso = {:a} && created >= {:d}',
          '',
          tetoDia + 1,
          0,
          { a: acesso.id, d: desdeDia },
        ).length
  if (nHora >= tetoHora || nDia >= tetoDia) {
    auditar(nome, args, 'limite', 0)
    return texto(
      { erro: 'limite', motivo: 'teto de chamadas deste acesso atingido; tente mais tarde' },
      true,
    )
  }
  let res = null
  try {
    res = TIPO_PROPOSTA[nome] ? propor(nome, args) : LEITURA[nome](args)
  } catch (err) {
    auditar(nome, args, 'erro', 0)
    return texto(
      {
        erro: 'falha_na_leitura',
        motivo: String(err && err.message ? err.message : err).slice(0, 200),
      },
      true,
    )
  }
  const deuErro = !!(res && res.erro)
  auditar(
    nome,
    args,
    deuErro ? 'erro' : 'ok',
    res && Array.isArray(res.itens) ? res.itens.length : 0,
  )
  try {
    acesso.set('ultimo_uso', agoraIso())
    $app.save(acesso)
  } catch (_) {}
  return texto(res, deuErro)
})
