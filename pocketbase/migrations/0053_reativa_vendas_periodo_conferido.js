// pocketbase/migrations/0053_reativa_vendas_periodo_conferido.js — 01/12/2026
// As vendas foram lidas duas vezes seguidas e a segunda (03/09 a 01/12) tomou o lugar da leitura do
// período conferido no Omie (02/09 a 30/11). Aqui o quadro volta a usar essa leitura, que continua
// guardada: troca qual lote está em uso, sem apagar dado e sem chamar o Omie. Só troca se existir um
// lote substituído, desse período e com CFOP; sem ele (ex.: banco de preview) não faz nada.
// Down: volta a usar o lote que estava em uso antes.
migrate(
  (app) => {
    const PERIODO = '2026-09-02|2026-11-30'
    let fonte = null
    try {
      fonte = app.findFirstRecordByFilter(
        'pcp_fontes',
        "fonte = 'omie' && recurso = 'vendas_90d' && aplicativo_ref = 'app1'",
      )
    } catch (_) {}
    if (!fonte || !fonte.getString('lote_ativo')) {
      console.log('0053: sem leitura de vendas; nada trocado')
      return
    }
    const periodoDe = (lote) => {
      try {
        return app.findRecordById('pcp_execucoes', lote.getString('execucao')).getString('cursor')
      } catch (_) {
        return ''
      }
    }
    const temCfop = (lote) => {
      try {
        const um = app.findFirstRecordByFilter('pcp_dados', 'lote = {:l}', { l: lote.id })
        return um.getString('conteudo').indexOf('com_cfop') >= 0
      } catch (_) {
        return false
      }
    }
    const atual = app.findRecordById('pcp_lotes', fonte.getString('lote_ativo'))
    if (periodoDe(atual) === PERIODO && temCfop(atual)) {
      console.log('0053: o periodo conferido ja esta em uso')
      return
    }
    const antigos = app.findRecordsByFilter(
      'pcp_lotes',
      "fonte = 'omie' && recurso = 'vendas_90d' && estado = 'substituido'",
      '',
      100,
      0,
    )
    const alvo = antigos.find((l) => periodoDe(l) === PERIODO && temCfop(l))
    if (!alvo) {
      console.log('0053: leitura do periodo conferido nao encontrada; nada trocado')
      return
    }
    atual.set('estado', 'substituido')
    app.save(atual)
    alvo.set('estado', 'completo')
    app.save(alvo)
    fonte.set('lote_ativo', alvo.id)
    fonte.set('ultimo_sucesso', alvo.getString('concluido_em'))
    app.save(fonte)
    console.log('0053: periodo conferido em uso; antes=' + atual.id + ' agora=' + alvo.id)
  },
  (app) => {
    const PERIODO = '2026-09-02|2026-11-30'
    let fonte = null
    try {
      fonte = app.findFirstRecordByFilter(
        'pcp_fontes',
        "fonte = 'omie' && recurso = 'vendas_90d' && aplicativo_ref = 'app1'",
      )
    } catch (_) {}
    if (!fonte || !fonte.getString('lote_ativo')) return
    const atual = app.findRecordById('pcp_lotes', fonte.getString('lote_ativo'))
    const periodoDe = (lote) => {
      try {
        return app.findRecordById('pcp_execucoes', lote.getString('execucao')).getString('cursor')
      } catch (_) {
        return ''
      }
    }
    if (periodoDe(atual) !== PERIODO) return
    const depois = app
      .findRecordsByFilter(
        'pcp_lotes',
        "fonte = 'omie' && recurso = 'vendas_90d' && estado = 'substituido'",
        '',
        100,
        0,
      )
      .filter((l) => l.getString('concluido_em') > atual.getString('concluido_em'))
    if (depois.length === 0) return
    const volta = depois[0]
    atual.set('estado', 'substituido')
    app.save(atual)
    volta.set('estado', 'completo')
    app.save(volta)
    fonte.set('lote_ativo', volta.id)
    fonte.set('ultimo_sucesso', volta.getString('concluido_em'))
    app.save(fonte)
  },
)
