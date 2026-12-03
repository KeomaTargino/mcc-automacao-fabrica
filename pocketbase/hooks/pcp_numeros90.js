// pocketbase/hooks/pcp_numeros90.js — SPEC-3-001 CA-3-03/CA-3-04
// Números reais por produto a partir dos lotes ativos dos 90 dias. SÓ LEITURA do banco; nenhuma
// chamada externa. Não calcula sugestão: faltam os parâmetros do PCP (CL-PEND-001).
// Venda soma só o item de pedido faturado ou autorizado; cancelado, denegado e devolvido ficam
// fora; devolvido em parte ou sem situação não é somado e é contado à parte. Unidades diferentes
// nunca se somam. Compra a chegar = pedida menos recebida, nunca negativa, só de lote lido com os
// pedidos em aberto.
routerAdd(
  'GET',
  '/backend/v1/pcp/numeros90',
  (e) => {
    const auth = e.auth
    if (!auth) return e.unauthorizedError('Sessão ausente ou expirada.')
    let perfil = null
    try {
      perfil = $app.findFirstRecordByFilter('pcp_perfis', 'usuario = {:u}', { u: auth.id })
    } catch (_) {}
    if (!perfil || !perfil.getBool('ativo')) return e.forbiddenError('perfil_invalido')
    if (perfil.getStringSlice('areas').indexOf('painel') === -1) {
      return e.forbiddenError('area_nao_autorizada')
    }

    const lerLote = (recurso) => {
      let fonte = null
      try {
        fonte = $app.findFirstRecordByFilter(
          'pcp_fontes',
          "fonte = 'omie' && recurso = {:r} && aplicativo_ref = 'app1'",
          { r: recurso },
        )
      } catch (_) {}
      if (!fonte || !fonte.getString('lote_ativo')) return null
      const regs = $app.findRecordsByFilter('pcp_dados', 'lote = {:l}', 'id', 20000, 0, {
        l: fonte.getString('lote_ativo'),
      })
      const itens = []
      for (const r of regs) {
        try {
          itens.push(JSON.parse(r.getString('conteudo')))
        } catch (_) {}
      }
      let periodo = null
      try {
        const lt = $app.findRecordById('pcp_lotes', fonte.getString('lote_ativo'))
        const c = $app.findRecordById('pcp_execucoes', lt.getString('execucao')).getString('cursor')
        if (c.indexOf('|') > 0) periodo = { de: c.split('|')[0], ate: c.split('|')[1] }
      } catch (_) {}
      return { lido_em: fonte.getString('ultimo_sucesso'), itens: itens, periodo: periodo }
    }
    const iso = (v) => {
      const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(v || '').trim())
      return m ? m[3] + '-' + m[2] + '-' + m[1] : null
    }
    const numero = (v) => {
      if (v === null || v === undefined || v === '') return null
      const n = Number(v)
      return n >= 0 ? n : null
    }

    const porProduto = {}
    const produto = (id) => {
      if (!porProduto[id]) {
        porProduto[id] = { vendido: {}, produzido: null, aberto: null, ordens: 0, chegar: {} }
      }
      return porProduto[id]
    }
    const leituras = { vendas: null, producao: null, compras: null }
    // Vendido aberto por CFOP e situação, só para conferência: não muda o total.
    const porCfop = {}

    const vendas = lerLote('vendas_90d')
    if (vendas) {
      let linhas = 0
      let naoSomadas = 0
      const comCfop = vendas.itens.every((p) => p.com_cfop === true)
      let ordem = 0
      for (const p of vendas.itens) {
        ordem += 1
        const info = p.infoCadastro || {}
        const sim = (k) => String(info[k] || '').toUpperCase() === 'S'
        const fora = sim('cancelado') || sim('denegado') || sim('devolvido')
        const confirmado =
          !fora && !sim('devolvido_parcial') && (sim('faturado') || sim('autorizado'))
        if (comCfop) {
          const situacao = sim('cancelado')
            ? 'cancelado'
            : sim('denegado')
              ? 'denegado'
              : sim('devolvido')
                ? 'devolvido'
                : sim('devolvido_parcial')
                  ? 'devolvido em parte'
                  : sim('faturado')
                    ? 'faturado'
                    : sim('autorizado')
                      ? 'autorizado sem faturar'
                      : 'sem situação'
          for (const d of p.det || []) {
            const pr = d.produto || {}
            const q = numero(pr.quantidade)
            if (q === null || !pr.codigo_produto) continue
            const cfop = String(pr.cfop || '') || 'sem CFOP'
            const u = String(pr.unidade || '').toUpperCase() || '?'
            const mapa = porCfop[pr.codigo_produto] || (porCfop[pr.codigo_produto] = {})
            const k = cfop + '|' + situacao + '|' + u
            if (!mapa[k]) {
              mapa[k] = {
                cfop: cfop,
                situacao: situacao,
                unidade: u,
                quantidade: 0,
                entra: confirmado,
                pedidos: 0,
                meses: {},
              }
            }
            const x = mapa[k]
            x.quantidade += q
            // mês do faturamento; o pedido conta uma vez, mesmo com duas linhas do produto
            const data = iso(info.dFat) || 'sem data'
            const mes = data === 'sem data' ? data : data.slice(0, 7)
            const m =
              x.meses[mes] || (x.meses[mes] = { quantidade: 0, pedidos: 0, ultimo: 0, dias: {} })
            const dd = m.dias[data] || (m.dias[data] = { quantidade: 0, pedidos: 0 })
            m.quantidade += q
            dd.quantidade += q
            if (m.ultimo !== ordem) {
              m.ultimo = ordem
              m.pedidos += 1
              dd.pedidos += 1
              x.pedidos += 1
            }
          }
        }
        if (fora) continue
        for (const d of p.det || []) {
          const pr = d.produto || {}
          const q = numero(pr.quantidade)
          if (!confirmado || q === null || !pr.codigo_produto) {
            naoSomadas += 1
            continue
          }
          const u = String(pr.unidade || '').toUpperCase() || '?'
          const alvo = produto(pr.codigo_produto).vendido
          alvo[u] = (alvo[u] || 0) + q
          linhas += 1
        }
      }
      leituras.vendas = {
        lido_em: vendas.lido_em,
        pedidos: vendas.itens.length,
        itens_somados: linhas,
        itens_nao_somados: naoSomadas,
        com_cfop: comCfop,
        periodo: vendas.periodo,
      }
    }

    const producao = lerLote('producao_90d')
    if (producao) {
      let concluidas = 0
      let abertas = 0
      let semData = 0
      let maisAntiga = null
      for (const o of producao.itens) {
        const i = o.identificacao || {}
        const fim = o.outrasInf || {}
        const q = numero(i.nQtde)
        if (!i.nCodProduto || q === null) {
          semData += 1
          continue
        }
        const alvo = produto(i.nCodProduto)
        if (String(fim.cConcluida || '').toUpperCase() === 'S') {
          if (!iso(fim.dConclusao)) {
            semData += 1
            continue
          }
          alvo.produzido = (alvo.produzido || 0) + q
          concluidas += 1
        } else {
          alvo.aberto = (alvo.aberto || 0) + q
          alvo.ordens += 1
          abertas += 1
          const prev = iso(i.dDtPrevisao)
          if (prev && (!maisAntiga || prev < maisAntiga)) maisAntiga = prev
        }
      }
      leituras.producao = {
        lido_em: producao.lido_em,
        concluidas: concluidas,
        abertas: abertas,
        nao_somadas: semData,
        previsao_aberta_mais_antiga: maisAntiga,
      }
    }

    const compras = lerLote('compras_receber')
    if (compras) {
      const velho = compras.itens.some((c) => c.somente_abertos !== true)
      let itensSomados = 0
      let naoSomados = 0
      if (!velho) {
        for (const c of compras.itens) {
          for (const it of c.produtos_consulta || []) {
            const pedida = numero(it.nQtde)
            const recebida = numero(it.nQtdeRec)
            if (!it.nCodProd || pedida === null || recebida === null || recebida > pedida) {
              naoSomados += 1
              continue
            }
            if (pedida === recebida) continue
            const u = String(it.cUnidade || '').toUpperCase() || '?'
            const alvo = produto(it.nCodProd).chegar
            alvo[u] = (alvo[u] || 0) + (pedida - recebida)
            itensSomados += 1
          }
        }
      }
      leituras.compras = {
        lido_em: compras.lido_em,
        precisa_reler: velho,
        pedidos: velho ? null : compras.itens.length,
        itens_a_chegar: velho ? null : itensSomados,
        itens_nao_somados: velho ? null : naoSomados,
      }
    }

    const cadastro = {}
    const catalogo = lerLote('produtos')
    if (catalogo) {
      for (const p of catalogo.itens) {
        if (p.produto_id) cadastro[p.produto_id] = p
      }
    }
    const redondo = (n) => Math.round(n * 1000) / 1000
    const lista = (mapa) =>
      Object.keys(mapa)
        .sort()
        .map((u) => ({ unidade: u, quantidade: redondo(mapa[u]) }))
    const produtos = Object.keys(porProduto).map((id) => {
      const n = porProduto[id]
      const c = cadastro[id]
      const vendido = lista(n.vendido)
      return {
        produto_id: id,
        codigo: c ? c.codigo : null,
        descricao: c ? c.descricao : null,
        unidade: c ? c.unidade : null,
        vendido: vendido,
        media_dia: vendido.map((v) => ({
          unidade: v.unidade,
          quantidade: redondo(v.quantidade / 90),
        })),
        produzido: n.produzido === null ? null : redondo(n.produzido),
        em_aberto: n.aberto === null ? null : redondo(n.aberto),
        ordens_abertas: n.ordens,
        a_chegar: lista(n.chegar),
        por_cfop: Object.keys(porCfop[id] || {})
          .sort()
          .map((k) => {
            const x = porCfop[id][k]
            x.quantidade = redondo(x.quantidade)
            x.meses = Object.keys(x.meses)
              .sort()
              .map((mes) => ({
                mes: mes,
                quantidade: redondo(x.meses[mes].quantidade),
                pedidos: x.meses[mes].pedidos,
                dias: Object.keys(x.meses[mes].dias)
                  .sort()
                  .map((data) => ({
                    dia: data,
                    quantidade: redondo(x.meses[mes].dias[data].quantidade),
                    pedidos: x.meses[mes].dias[data].pedidos,
                  })),
              }))
            return x
          }),
      }
    })
    const peso = (p) => p.vendido.reduce((s, v) => s + v.quantidade, 0)
    produtos.sort((a, b) => peso(b) - peso(a))
    return e.json(200, { leituras: leituras, produtos: produtos })
  },
  $apis.requireAuth(),
)
