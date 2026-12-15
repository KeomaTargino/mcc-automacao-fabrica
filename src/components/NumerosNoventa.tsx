import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import Aviso from '@/components/Aviso'
import pb from '@/lib/pocketbase/client'
import { mensagemDeErro, textoSeguro } from '@/lib/pcp/textos'
import { dataEHora } from '@/lib/pcp/formato'

// Números reais por produto dos 90 dias (SPEC-3-001). Só mostra o que foi lido do Omie; a
// sugestão fica pendente até o PCP enviar os parâmetros (CL-PEND-001).
interface Qtd {
  unidade: string
  quantidade: number
}
interface ProdutoNumeros {
  produto_id: string
  codigo: string | null
  descricao: string | null
  unidade: string | null
  vendido: Qtd[]
  media_dia: Qtd[]
  produzido: number | null
  em_aberto: number | null
  ordens_abertas: number
  a_chegar: Qtd[]
  por_cfop?: (Qtd & {
    cfop: string
    situacao: string
    entra: boolean
    pedidos?: number
    meses?: {
      mes: string
      quantidade: number
      pedidos: number
      dias?: { dia: string; quantidade: number; pedidos: number }[]
    }[]
  })[]
}
interface Numeros {
  leituras: {
    vendas: {
      lido_em: string
      pedidos: number
      itens_somados: number
      itens_nao_somados: number
      com_cfop?: boolean
      periodo?: { de: string; ate: string } | null
    } | null
    producao: {
      lido_em: string
      concluidas: number
      abertas: number
      nao_somadas: number
      previsao_aberta_mais_antiga: string | null
    } | null
    compras: {
      lido_em: string
      precisa_reler: boolean
      pedidos: number | null
      itens_a_chegar: number | null
      itens_nao_somados: number | null
    } | null
  }
  produtos: ProdutoNumeros[]
}

const MOSTRAR = 30

const numero = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 3 })
const quantidades = (lista: Qtd[]) =>
  lista.length === 0
    ? 'nada na leitura'
    : lista.map((v) => `${numero(v.quantidade)} ${v.unidade}`).join(' + ')
const dia = (iso: string) => iso.split('-').reverse().join('/')
const mesAno = (mes: string) => (mes === 'sem data' ? mes : dia(mes))
const emPedidos = (n: number) => `${n} ${n === 1 ? 'pedido' : 'pedidos'}`

const NumerosNoventa = () => {
  const [dados, setDados] = useState<Numeros | null>(null)
  const [erro, setErro] = useState('')
  const [busca, setBusca] = useState('')
  const [carregando, setCarregando] = useState(true)

  const carregar = async () => {
    setCarregando(true)
    setErro('')
    try {
      setDados((await pb.send('/backend/v1/pcp/numeros90', { method: 'GET' })) as Numeros)
    } catch (e: any) {
      setErro(textoSeguro(mensagemDeErro(e), 'Não foi possível carregar os números agora.'))
    } finally {
      setCarregando(false)
    }
  }

  useEffect(() => {
    carregar()
  }, [])

  // Tabela para conferir com o relatório do Omie: só produto, CFOP e quantidades, sem cliente ou valor.
  const baixar = () => {
    const linhas = [
      ['codigo', 'cfop', 'situacao', 'entra_no_total', 'unidade', 'quantidade', 'pedidos'],
    ]
    for (const p of dados?.produtos ?? []) {
      for (const c of p.por_cfop ?? []) {
        linhas.push([
          p.codigo ?? p.produto_id,
          c.cfop,
          c.situacao,
          c.entra ? 'sim' : 'nao',
          c.unidade,
          String(c.quantidade).replace('.', ','),
          String(c.pedidos ?? ''),
        ])
      }
    }
    const texto = linhas.map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';'))
    const url = URL.createObjectURL(
      new Blob(['﻿' + texto.join('\r\n')], { type: 'text/csv;charset=utf-8' }),
    )
    const a = document.createElement('a')
    a.href = url
    const periodo = dados?.leituras.vendas?.periodo
    a.download = `vendido-por-cfop${periodo ? `-${periodo.de}-a-${periodo.ate}` : ''}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const termo = busca.trim().toLowerCase()
  const achados = (dados?.produtos ?? []).filter(
    (p) =>
      !termo ||
      String(p.codigo ?? '')
        .toLowerCase()
        .includes(termo) ||
      String(p.descricao ?? '')
        .toLowerCase()
        .includes(termo),
  )
  const l = dados?.leituras
  const maisAntiga = l?.producao?.previsao_aberta_mais_antiga
  const antiga = maisAntiga ? ` (a mais antiga prevista para ${dia(maisAntiga)})` : ''

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Números reais dos últimos 90 dias</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Lidos do Omie, por produto. A sugestão de cada um está pendente: faltam estoque mínimo,
          lote, margem e prazo, que o PCP precisa informar.
        </p>
        <Button variant="outline" onClick={carregar} disabled={carregando}>
          {carregando ? 'Atualizando…' : 'Atualizar os números'}
        </Button>
        {l?.vendas?.com_cfop && (
          <Button variant="outline" onClick={baixar} className="ml-2">
            Baixar o vendido por CFOP
          </Button>
        )}
        {erro && <Aviso nivel="atencao">{erro}</Aviso>}
        {l && (
          <ul className="list-disc list-inside text-muted-foreground">
            <li>
              Vendas:{' '}
              {l.vendas
                ? `${l.vendas.pedidos} pedidos, ${l.vendas.itens_somados} itens somados, ${
                    l.vendas.itens_nao_somados
                  } sem confirmação (lido em ${dataEHora(l.vendas.lido_em)})${
                    l.vendas.periodo
                      ? `, período de ${dia(l.vendas.periodo.de)} a ${dia(l.vendas.periodo.ate)}`
                      : ''
                  }`
                : 'ainda não lidas'}
            </li>
            <li>
              Produção:{' '}
              {l.producao
                ? [
                    `${l.producao.concluidas} ordens concluídas no período`,
                    `${l.producao.abertas} em aberto${antiga}`,
                    `${l.producao.nao_somadas} sem dado`,
                  ].join(', ')
                : 'ainda não lida'}
            </li>
            <li>
              Compras a chegar:{' '}
              {!l.compras
                ? 'ainda não lidas'
                : l.compras.precisa_reler
                  ? 'é preciso ler de novo (clique em "Ler compras a chegar")'
                  : `${l.compras.pedidos} pedidos em aberto, ${l.compras.itens_a_chegar} itens a chegar, ${l.compras.itens_nao_somados} sem dado`}
            </li>
          </ul>
        )}
        {l?.vendas && !l.vendas.com_cfop && (
          <p className="text-muted-foreground">
            Para ver o vendido por CFOP, clique em "Ler vendas" até completar de novo.
          </p>
        )}
        {dados && dados.produtos.length > 0 && (
          <>
            <Input
              className="max-w-sm"
              placeholder="Buscar por código ou nome"
              aria-label="Buscar produto por código ou nome"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
            />
            <p className="text-muted-foreground">
              Mostrando {Math.min(achados.length, MOSTRAR)} de {achados.length} produtos, os mais
              vendidos primeiro.
            </p>
            <ul className="space-y-2">
              {achados.slice(0, MOSTRAR).map((p) => (
                <li key={p.produto_id} className="rounded-md border px-3 py-2 break-words">
                  <p className="font-medium">
                    {p.codigo
                      ? `${p.codigo} — ${p.descricao}`
                      : 'Produto que não está no catálogo lido'}
                    {p.unidade ? ` (${p.unidade})` : ''}
                  </p>
                  <p>
                    Vendido: {quantidades(p.vendido)} · Média por dia: {quantidades(p.media_dia)}
                  </p>
                  <p>
                    Produzido: {p.produzido === null ? 'nada na leitura' : numero(p.produzido)} · Em
                    ordens abertas:{' '}
                    {p.em_aberto === null
                      ? 'nada na leitura'
                      : `${numero(p.em_aberto)} (${p.ordens_abertas} ordens)`}{' '}
                    · Compras a chegar:{' '}
                    {l?.compras && !l.compras.precisa_reler
                      ? quantidades(p.a_chegar)
                      : 'sem informação'}
                  </p>
                  {p.por_cfop && p.por_cfop.length > 0 && (
                    <details>
                      <summary className="cursor-pointer underline">
                        Ver o vendido por CFOP e situação
                      </summary>
                      <ul className="list-disc list-inside text-muted-foreground">
                        {p.por_cfop.map((c) => (
                          <li key={`${c.cfop}|${c.situacao}|${c.unidade}`}>
                            CFOP {c.cfop} · {c.situacao} · {numero(c.quantidade)} {c.unidade}
                            {c.pedidos ? ` em ${emPedidos(c.pedidos)}` : ''}
                            {c.entra ? '' : ' (fora do total)'}
                            {c.meses && c.meses.length > 0 && (
                              <span className="block pl-5">
                                {c.meses
                                  .map(
                                    (m) =>
                                      `${mesAno(m.mes)}: ${numero(m.quantidade)} (${emPedidos(m.pedidos)})`,
                                  )
                                  .join(' · ')}
                              </span>
                            )}
                            {c.meses?.some((m) => m.dias?.length) && (
                              <details className="pl-5">
                                <summary className="cursor-pointer underline">Dia a dia</summary>
                                {c.meses.map((m) => (
                                  <p key={m.mes}>
                                    {mesAno(m.mes)}:{' '}
                                    {(m.dias ?? [])
                                      .map(
                                        (d) =>
                                          `${d.dia === 'sem data' ? d.dia : dia(d.dia).slice(0, 5)}: ${numero(d.quantidade)} (${emPedidos(d.pedidos)})`,
                                      )
                                      .join(' · ')}
                                  </p>
                                ))}
                              </details>
                            )}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <p className="text-warning">Sugestão pendente: faltam os parâmetros do PCP.</p>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  )
}

export default NumerosNoventa
