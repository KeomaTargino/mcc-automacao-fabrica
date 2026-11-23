// pocketbase/hooks/pcp_tmp_forma_omie.js — TEMPORÁRIO (23/11/2026), remover logo após o uso.
// Faz UMA leitura mínima por chamada (2 registros) e devolve só a FORMA da resposta do Omie: nomes de
// campo e tipos, e valores curtos que não sejam dado pessoal. Protegido por segredo TMP_FORMA_OMIE.
// Só métodos de consulta. Nunca devolve chave, segredo nem nome, documento ou contato de cliente.
routerAdd('POST', '/backend/v1/pcp/tmp-forma-omie', (e) => {
  const esperado = $secrets.get('TMP_FORMA_OMIE') || ''
  const headers = e.requestInfo().headers || {}
  const token = String(headers['authorization'] || '')
    .replace(/^Bearer\s+/i, '')
    .trim()
  if (!esperado || token !== esperado) return e.unauthorizedError('negado')
  const appKey = $secrets.get('OMIE_APP_KEY')
  const appSecret = $secrets.get('OMIE_APP_SECRET')
  if (!appKey || !appSecret) return e.json(200, { ok: false, erro: 'credencial_ausente' })
  const k = String((e.requestInfo().body || {}).k || '')
  const BASE = 'https://app.omie.com.br/api/v1/'
  const CHAMADAS = {
    pedidos: {
      url: BASE + 'produtos/pedido/',
      call: 'ListarPedidos',
      param: [{ pagina: 1, registros_por_pagina: 2 }],
    },
    pedidos_resumo: {
      url: BASE + 'produtos/pedido/',
      call: 'ListarPedidos',
      param: [{ pagina: 1, registros_por_pagina: 2, apenas_resumo: 'S' }],
    },
    pedidos_ultima: {
      url: BASE + 'produtos/pedido/',
      call: 'ListarPedidos',
      param: [
        {
          pagina: 1,
          registros_por_pagina: 2,
          ordenar_por: 'DATA_LANCAMENTO',
          ordem_decrescente: 'S',
        },
      ],
    },
    estoque: {
      url: BASE + 'estoque/consulta/',
      call: 'ListarPosEstoque',
      param: [{ nPagina: 1, nRegPorPagina: 2, dDataPosicao: '', cExibeTodos: 'S' }],
    },
    produtos: {
      url: BASE + 'geral/produtos/',
      call: 'ListarProdutosResumido',
      param: [
        {
          pagina: 1,
          registros_por_pagina: 2,
          apenas_importado_api: 'N',
          filtrar_apenas_omiepdv: 'N',
        },
      ],
    },
    ordens: {
      url: BASE + 'produtos/op/',
      call: 'ListarOrdemProducao',
      param: [{ pagina: 1, registros_por_pagina: 2 }],
    },
  }
  const c = CHAMADAS[k]
  if (!c)
    return e.json(200, { ok: false, erro: 'chamada_desconhecida', opcoes: Object.keys(CHAMADAS) })
  let res = null
  try {
    res = $http.send({
      url: c.url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        call: c.call,
        app_key: appKey,
        app_secret: appSecret,
        param: c.param,
      }),
      timeout: 40,
    })
  } catch (err) {
    return e.json(200, { ok: false, erro: 'sem_resposta' })
  }
  let j = null
  try {
    j = res.json
  } catch (_) {}
  const SENS =
    /nome|razao|fantasia|cnpj|cpf|email|fone|telefone|endereco|cep|contato|obs|bairro|cidade|complemento|logradouro/i
  const forma = (v, chave, d) => {
    if (v === null || v === undefined) return 'null'
    if (Array.isArray(v))
      return v.length === 0 ? 'array(0)' : ['array(' + v.length + ')', forma(v[0], chave, d + 1)]
    if (typeof v === 'object') {
      if (d > 7) return 'objeto...'
      const o = {}
      for (const kk of Object.keys(v)) o[kk] = forma(v[kk], kk, d + 1)
      return o
    }
    if (typeof v === 'string') {
      if (SENS.test(chave) || v.length > 14) return 'texto(' + v.length + ')'
      return 'texto:' + v
    }
    return typeof v + ':' + v
  }
  return e.json(200, {
    ok: res.statusCode >= 200 && res.statusCode < 300,
    http: res.statusCode,
    chamada: k,
    forma: forma(j, 'raiz', 0),
  })
})
