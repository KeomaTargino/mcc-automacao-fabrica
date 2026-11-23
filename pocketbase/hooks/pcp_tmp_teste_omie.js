// pocketbase/hooks/pcp_tmp_teste_omie.js — TEMPORÁRIO (23/11/2026), remover logo após o teste.
// Faz UMA leitura mínima no Omie (ListarProdutosResumido, 1 registro) para saber se a chave do cofre
// funciona. Protegido por segredo TMP_TESTE_OMIE (nada fixo no código). Devolve só o código HTTP e
// uma mensagem curta de erro; nunca devolve chave, segredo nem dado de produto.
routerAdd('POST', '/backend/v1/pcp/tmp-teste-omie', (e) => {
  const esperado = $secrets.get('TMP_TESTE_OMIE') || ''
  const headers = e.requestInfo().headers || {}
  const token = String(headers['authorization'] || '')
    .replace(/^Bearer\s+/i, '')
    .trim()
  if (!esperado || token !== esperado) return e.unauthorizedError('negado')
  const appKey = $secrets.get('OMIE_APP_KEY')
  const appSecret = $secrets.get('OMIE_APP_SECRET')
  if (!appKey || !appSecret) return e.json(200, { ok: false, erro: 'credencial_ausente' })
  let res = null
  try {
    res = $http.send({
      url: 'https://app.omie.com.br/api/v1/geral/produtos/',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        call: 'ListarProdutosResumido',
        app_key: appKey,
        app_secret: appSecret,
        param: [
          {
            pagina: 1,
            registros_por_pagina: 1,
            apenas_importado_api: 'N',
            filtrar_apenas_omiepdv: 'N',
          },
        ],
      }),
      timeout: 20,
    })
  } catch (err) {
    return e.json(200, { ok: false, erro: 'sem_resposta' })
  }
  let j = null
  try {
    j = res.json
  } catch (_) {}
  const falha = j && (j.faultstring || j.faultcode) ? String(j.faultstring || j.faultcode) : ''
  return e.json(200, {
    ok: res.statusCode >= 200 && res.statusCode < 300 && !falha,
    http: res.statusCode,
    total_de_registros: j && j.total_de_registros !== undefined ? j.total_de_registros : null,
    pagina: j && j.pagina !== undefined ? j.pagina : null,
    falha: falha.slice(0, 200),
  })
})
