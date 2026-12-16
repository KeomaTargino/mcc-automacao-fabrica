import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import Aviso from '@/components/Aviso'
import ComoFunciona from '@/components/ComoFunciona'
import Confirmar from '@/components/Confirmar'
import Selo from '@/components/Selo'
import { mensagemDeErro } from '@/lib/pcp/textos'
import {
  QUEM_DECIDE,
  destinoRascunho,
  quando,
  rotuloCampo,
  rotuloFerramenta,
  rotuloMeta,
  rotuloTipoProposta,
} from '@/lib/pcp/agentes-telas'
import {
  decidirProposta,
  listarPropostas,
  type EstadoProposta,
  type FonteProposta,
  type PropostaAgente,
} from '@/services/pcp-agentes'
import { toast } from 'sonner'

// SPEC-4-008 (CA-4-38): propostas dos agentes do Maestro. Proposta não executa nada: aceitar cria só
// um rascunho no fluxo que já existe (requisição, programação, ação do alerta, resultado da meta);
// recusar exige motivo. O servidor diz em cada proposta se a pessoa pode decidir.

const ABAS: { estado: EstadoProposta; rotulo: string }[] = [
  { estado: 'pendente', rotulo: 'Pendentes' },
  { estado: 'aceita', rotulo: 'Aceitas' },
  { estado: 'recusada', rotulo: 'Recusadas' },
  { estado: 'expirada', rotulo: 'Expiradas' },
]

const VAZIO: Record<EstadoProposta, string> = {
  pendente: 'Nenhuma proposta esperando decisão.',
  aceita: 'Nenhuma proposta aceita ainda.',
  recusada: 'Nenhuma proposta recusada.',
  expirada: 'Nenhuma proposta expirada.',
}

const textoDoErro = (e: any): string => {
  if (e?.status === 403) return 'Você não decide este tipo de proposta.'
  if (e?.status) return mensagemDeErro(e)
  return 'Não foi possível concluir agora. Tente de novo em instantes.'
}

const texto = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'number') return v.toLocaleString('pt-BR')
  if (typeof v === 'boolean') return v ? 'sim' : 'não'
  if (typeof v === 'string') return v
  return '—'
}

const copiar = async (valor: string) => {
  try {
    await navigator.clipboard.writeText(valor)
    toast.success('Texto copiado.', { duration: 3000 })
  } catch {
    toast.error('Não foi possível copiar. Selecione o texto e copie à mão.', { duration: 6000 })
  }
}

/** Campos simples (texto e número) do conteúdo, na ordem em que vieram. */
function Campos({ dados, pular = [] }: { dados: Record<string, unknown>; pular?: string[] }) {
  const pares = Object.entries(dados).filter(
    ([k, v]) =>
      !pular.includes(k) &&
      (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'),
  )
  if (pares.length === 0) return null
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
      {pares.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{rotuloCampo(k)}</dt>
          <dd className="break-words">{texto(v)}</dd>
        </div>
      ))}
    </dl>
  )
}

type Linha = {
  dia?: unknown
  recurso?: unknown
  produto?: unknown
  quantidade?: unknown
  unidade?: unknown
}

function LinhasProgramacao({ linhas }: { linhas: Linha[] }) {
  if (linhas.length === 0) return <p className="text-muted-foreground">Sem linhas.</p>
  return (
    <>
      <div className="space-y-2 md:hidden">
        {linhas.map((l, i) => (
          <div key={i} className="rounded-md border p-2">
            <p className="font-medium break-words">{texto(l.produto)}</p>
            <p className="text-xs text-muted-foreground">
              {texto(l.dia)} · {texto(l.recurso)} · {texto(l.quantidade)} {texto(l.unidade)}
            </p>
          </div>
        ))}
      </div>
      <div className="hidden md:block">
        <Table className="w-full text-sm text-left">
          <TableHeader>
            <TableRow className="border-b text-xs text-muted-foreground">
              <TableHead className="py-2 pr-3">Dia</TableHead>
              <TableHead className="py-2 pr-3">Recurso</TableHead>
              <TableHead className="py-2 pr-3">Produto</TableHead>
              <TableHead className="py-2 pr-3 text-right">Quantidade</TableHead>
              <TableHead className="py-2">Unidade</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {linhas.map((l, i) => (
              <TableRow key={i} className="border-b">
                <TableCell className="py-2 pr-3">{texto(l.dia)}</TableCell>
                <TableCell className="py-2 pr-3">{texto(l.recurso)}</TableCell>
                <TableCell className="py-2 pr-3">{texto(l.produto)}</TableCell>
                <TableCell className="py-2 pr-3 text-right">{texto(l.quantidade)}</TableCell>
                <TableCell className="py-2">{texto(l.unidade)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  )
}

/** O conteúdo da proposta, do jeito de cada tipo. */
function Conteudo({ p }: { p: PropostaAgente }) {
  const c = (p.conteudo ?? {}) as Record<string, unknown>
  if (p.tipo === 'programacao') {
    const linhas = Array.isArray(c.linhas) ? (c.linhas as Linha[]) : []
    return (
      <div className="space-y-2">
        <Campos dados={c} pular={['linhas']} />
        <LinhasProgramacao linhas={linhas} />
      </div>
    )
  }
  if (p.tipo === 'mensagem_fornecedor') {
    const t = typeof c.texto === 'string' ? c.texto : ''
    return (
      <div className="space-y-2">
        <Campos dados={c} pular={['texto']} />
        {t && (
          <>
            <p className="whitespace-pre-wrap break-words rounded-md border bg-muted p-3">{t}</p>
            <Button variant="outline" size="sm" onClick={() => copiar(t)}>
              Copiar texto
            </Button>
            <p className="text-xs text-muted-foreground">
              O sistema não envia esta mensagem. Quem decide copia e manda pelo canal de costume.
            </p>
          </>
        )}
      </div>
    )
  }
  if (p.tipo === 'veredito_loop') {
    return (
      <div className="space-y-2">
        <p className="font-medium">{rotuloMeta(c.loop)}</p>
        <Campos dados={c} pular={['loop']} />
      </div>
    )
  }
  return <Campos dados={c} />
}

function Fontes({ fontes }: { fontes: PropostaAgente['fontes'] }) {
  const lista = Array.isArray(fontes) ? fontes : []
  if (lista.length === 0) return null
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">De onde vieram os números</p>
      <ul className="list-disc pl-5 text-xs text-muted-foreground">
        {lista.map((f, i) => {
          if (typeof f === 'string') return <li key={i}>{rotuloFerramenta(f)}</li>
          const fo = f as FonteProposta
          const nome = rotuloFerramenta(String(fo.ferramenta ?? fo.nome ?? ''))
          return (
            <li key={i}>
              {nome}
              {fo.periodo ? ` — ${fo.periodo}` : ''}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Decisao({ p, aoDecidir }: { p: PropostaAgente; aoDecidir: () => void }) {
  const [motivo, setMotivo] = useState('')
  const [enviando, setEnviando] = useState(false)
  const destino = destinoRascunho(p.tipo, p.conteudo)

  if (!p.pode_decidir) {
    return (
      <p className="text-xs text-muted-foreground">
        Quem decide: {QUEM_DECIDE[p.tipo] ?? 'a pessoa responsável pela área'}.
      </p>
    )
  }

  const decidir = async (decisao: 'aceitar' | 'recusar') => {
    setEnviando(true)
    try {
      await decidirProposta(p.id, decisao, motivo.trim())
      if (decisao === 'aceitar') {
        toast.success(
          destino ? `Aceita. O rascunho está em ${destino.rotulo}.` : 'Proposta aceita.',
          { duration: 6000 },
        )
      } else {
        toast.success('Proposta recusada.', { duration: 4000 })
      }
      setMotivo('')
      aoDecidir()
    } catch (e: any) {
      toast.error(textoDoErro(e), { duration: Infinity, closeButton: true })
    } finally {
      setEnviando(false)
    }
  }

  const idMotivo = `motivo-${p.id}`
  return (
    <div className="space-y-2 border-t pt-3">
      <Label htmlFor={idMotivo}>Motivo (obrigatório para recusar)</Label>
      <Textarea
        id={idMotivo}
        rows={2}
        maxLength={500}
        value={motivo}
        onChange={(e) => setMotivo(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Confirmar
          titulo="Aceitar a proposta?"
          resumo={
            destino
              ? `Vira um rascunho em ${destino.rotulo}. Nada é publicado, aprovado nem gravado no Omie: o próximo passo continua sendo seu.`
              : 'Nada é enviado nem gravado: a proposta fica marcada como aceita.'
          }
          rotuloBotao="Aceitar"
          onConfirmar={() => decidir('aceitar')}
        >
          <Button size="sm" disabled={enviando}>
            Aceitar
          </Button>
        </Confirmar>
        <Button
          size="sm"
          variant="outline"
          disabled={enviando || !motivo.trim()}
          onClick={() => decidir('recusar')}
        >
          Recusar
        </Button>
      </div>
    </div>
  )
}

const Propostas = () => {
  const [estado, setEstado] = useState<EstadoProposta>('pendente')
  const [itens, setItens] = useState<PropostaAgente[] | null>(null)
  const [erro, setErro] = useState<string | null>(null)

  const carregar = useCallback(() => {
    setItens(null)
    listarPropostas(estado)
      .then((r) => {
        setItens(r.itens)
        setErro(null)
      })
      .catch((e: any) =>
        setErro(
          e?.status === 403
            ? 'Seu acesso não mostra propostas dos agentes.'
            : 'Não foi possível carregar as propostas agora. Tente de novo em instantes.',
        ),
      )
  }, [estado])

  useEffect(() => {
    carregar()
  }, [carregar])

  return (
    <div className="container mx-auto py-8 px-4">
      <h1 className="text-3xl font-bold mb-2">Propostas dos agentes</h1>
      <p className="text-sm text-muted-foreground mb-3" data-subtitulo>
        O que os agentes do Maestro sugerem e quem decidiu.
      </p>
      <ComoFunciona>
        <p>
          Os agentes leem o sistema e sugerem. Nada acontece sem uma pessoa: aceitar cria um
          rascunho na tela de costume, e publicar, aprovar ou tratar continua sendo seu.
        </p>
        <p>Recusar pede o motivo, para o agente aprender. Proposta sem decisão expira em 7 dias.</p>
        <p>Cada pessoa só decide o tipo de proposta da área dela.</p>
      </ComoFunciona>

      <Tabs value={estado} onValueChange={(v) => setEstado(v as EstadoProposta)} className="mb-4">
        <TabsList className="flex h-auto flex-wrap">
          {ABAS.map((a) => (
            <TabsTrigger key={a.estado} value={a.estado}>
              {a.rotulo}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {erro && <Aviso nivel="bloqueio">{erro}</Aviso>}

      {!erro && itens === null && <Skeleton className="h-24 w-full" aria-label="Atualizando…" />}

      {!erro && itens !== null && itens.length === 0 && <p className="text-sm">{VAZIO[estado]}</p>}

      {!erro && itens !== null && itens.length > 0 && (
        <div className="space-y-4">
          {itens.map((p) => {
            const destino = destinoRascunho(p.tipo, p.conteudo)
            return (
              <Card key={p.id}>
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <CardTitle className="min-w-0 break-words text-base">
                      {rotuloTipoProposta(p.tipo)}
                    </CardTitle>
                    <Selo estado={p.estado} />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {p.agente} · {quando(p.created)}
                  </p>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  {p.motivo && <p className="break-words">{p.motivo}</p>}
                  <Conteudo p={p} />
                  <Fontes fontes={p.fontes} />

                  {p.estado === 'pendente' && <Decisao p={p} aoDecidir={carregar} />}

                  {p.estado !== 'pendente' && (
                    <div className="space-y-1 border-t pt-3 text-xs text-muted-foreground">
                      {p.decidido_por_nome && (
                        <p>
                          Decidido por {p.decidido_por_nome} em {quando(p.decidido_em)}.
                        </p>
                      )}
                      {p.motivo_decisao && (
                        <p className="break-words">Motivo: {p.motivo_decisao}</p>
                      )}
                      {p.estado === 'aceita' && destino && (
                        <p>
                          Rascunho em{' '}
                          <Link to={destino.rota} className="underline">
                            {destino.rotulo}
                          </Link>
                          .
                        </p>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default Propostas
