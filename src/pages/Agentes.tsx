import { useCallback, useEffect, useMemo, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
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
import { copiarTexto } from '@/lib/copiar'
import {
  quando,
  resultadoChamada,
  rotuloEscopo,
  rotuloFerramenta,
  tipoDoEscopo,
} from '@/lib/pcp/agentes-telas'
import {
  criarAcesso,
  listarAcessos,
  listarChamadas,
  revogarAcesso,
  salvarConfig,
  type AcessoAgente,
  type ChamadaAgente,
  type RespostaAcessos,
} from '@/services/pcp-agentes'
import { toast } from 'sonner'

// SPEC-4-008 (CA-4-36, CA-4-41): acessos dos agentes do Maestro ao sistema. Só administrador do
// sistema (área painel + ação administrar_usuarios) vê esta tela; o servidor confere de novo.
// A chave de acesso volta uma vez, fica só na memória desta tela e some ao sair ou ao confirmar.

const SEM_ACESSO = 'Só um administrador do sistema vê esta tela.'

// Endereço do MCP que vai no conector do Maestro ("Adicionar via URL", tipo HTTP, autenticação Token).
const ENDERECO_MCP = `${String(import.meta.env.VITE_POCKETBASE_URL || '').replace(/\/+$/, '')}/backend/v1/agentes/mcp`

/** Campo só de leitura que se seleciona inteiro ao tocar, com botão Copiar ao lado. */
function CampoCopiar({
  id,
  rotulo,
  valor,
  aoCopiar,
}: {
  id: string
  rotulo: string
  valor: string
  aoCopiar: () => void
}) {
  const selecionar = (e: { currentTarget: HTMLInputElement }) => e.currentTarget.select()
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{rotulo}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          readOnly
          value={valor}
          onFocus={selecionar}
          onClick={selecionar}
          className="min-w-0 flex-1 font-mono text-xs"
          autoComplete="off"
          spellCheck={false}
        />
        <Button type="button" variant="outline" onClick={aoCopiar}>
          Copiar
        </Button>
      </div>
    </div>
  )
}

const textoDoErro = (e: any): string => {
  if (e?.status === 403) return SEM_ACESSO
  if (e?.status) return mensagemDeErro(e)
  return 'Não foi possível concluir agora. Tente de novo em instantes.'
}

const estadoDoAcesso = (a: AcessoAgente): string =>
  a.revogado_em ? 'revogado' : a.ligado ? 'ligado' : 'desligado'

const numero = (n: number | null | undefined) =>
  typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('pt-BR') : '—'

const Agentes = () => {
  const [dados, setDados] = useState<RespostaAcessos | null>(null)
  const [chamadas, setChamadas] = useState<ChamadaAgente[] | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const [nome, setNome] = useState('')
  const [escolhidos, setEscolhidos] = useState<string[]>([])
  const [chaveNova, setChaveNova] = useState<{ nome: string; token: string } | null>(null)
  const [tetoHora, setTetoHora] = useState('')
  const [tetoDia, setTetoDia] = useState('')

  const carregar = useCallback(() => {
    listarAcessos()
      .then((r) => {
        setDados(r)
        setTetoHora(String(r.config.teto_hora_por_acesso ?? ''))
        setTetoDia(String(r.config.teto_dia_por_acesso ?? ''))
        setErro(null)
      })
      .catch((e: any) =>
        setErro(
          e?.status === 403
            ? SEM_ACESSO
            : 'Não foi possível carregar os acessos agora. Tente de novo em instantes.',
        ),
      )
    listarChamadas(50)
      .then((r) => setChamadas(r.itens))
      .catch(() => setChamadas(null))
  }, [])

  useEffect(() => {
    carregar()
  }, [carregar])

  const agir = async (fn: () => Promise<any>, ok: string) => {
    setAviso(null)
    try {
      const r = await fn()
      setAviso(ok)
      toast.success(ok, { duration: 4000 })
      return r ?? true
    } catch (e: any) {
      const msg = textoDoErro(e)
      setAviso(msg)
      toast.error(msg, { duration: Infinity, closeButton: true })
      return null
    } finally {
      carregar()
    }
  }

  const grupos = useMemo(() => {
    const todos = dados?.escopos_disponiveis ?? []
    return {
      leitura: todos.filter((e) => tipoDoEscopo(e.escopo) === 'leitura'),
      proposta: todos.filter((e) => tipoDoEscopo(e.escopo) === 'proposta'),
    }
  }, [dados])

  const acessos = useMemo(
    () =>
      (dados?.itens ?? []).slice().sort((a, b) => {
        const ra = a.revogado_em ? 1 : 0
        const rb = b.revogado_em ? 1 : 0
        return ra - rb || a.nome.localeCompare(b.nome, 'pt-BR')
      }),
    [dados],
  )

  const alternar = (escopo: string) =>
    setEscolhidos((l) => (l.includes(escopo) ? l.filter((x) => x !== escopo) : [...l, escopo]))

  const copiar = async (texto: string, oQue: string) => {
    if (await copiarTexto(texto)) toast.success(`${oQue} copiado.`, { duration: 3000 })
    else
      toast.error(
        'O navegador bloqueou a cópia. Toque no campo: ele fica todo selecionado para copiar.',
        {
          duration: 8000,
        },
      )
  }

  if (erro) {
    return (
      <div className="container mx-auto py-8 px-4">
        <h1 className="text-3xl font-bold mb-4">Agentes</h1>
        <Aviso nivel="bloqueio">{erro}</Aviso>
      </div>
    )
  }

  if (!dados) {
    return (
      <div className="container mx-auto py-8 px-4">
        <h1 className="text-3xl font-bold mb-4">Agentes</h1>
        <Skeleton className="h-24 w-full" aria-label="Atualizando…" />
      </div>
    )
  }

  const ligados = dados.config.agentes_ligados
  const horaNum = Number(tetoHora)
  const diaNum = Number(tetoDia)
  const tetosValidos =
    Number.isInteger(horaNum) && horaNum > 0 && Number.isInteger(diaNum) && diaNum >= horaNum

  const caixasDeEscopo = (lista: { escopo: string; ferramentas: string[] }[]) => (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {lista.map((e) => {
        const id = `escopo-${e.escopo.replace(/[^a-z0-9]/gi, '-')}`
        return (
          <div key={e.escopo} className="flex min-w-0 items-start gap-2 rounded-md border p-2">
            <Checkbox
              id={id}
              checked={escolhidos.includes(e.escopo)}
              onCheckedChange={() => alternar(e.escopo)}
              className="mt-0.5"
            />
            <div className="min-w-0">
              <Label htmlFor={id} className="font-medium">
                {rotuloEscopo(e.escopo)}
              </Label>
              <p className="text-xs text-muted-foreground break-words">
                {e.ferramentas.map(rotuloFerramenta).join(' · ')}
              </p>
            </div>
          </div>
        )
      })}
    </div>
  )

  return (
    <div className="container mx-auto py-8 px-4">
      <h1 className="text-3xl font-bold mb-2">Agentes</h1>
      <p className="text-sm text-muted-foreground mb-3" data-subtitulo>
        Quais agentes do Maestro leem o sistema e o que cada um pode ver.
      </p>
      <ComoFunciona>
        <p>
          Cada agente do Maestro tem um acesso próprio. O acesso só lê o sistema e, quando liberado,
          deixa o agente propor; quem decide é sempre uma pessoa, na tela de Propostas.
        </p>
        <p>
          Nenhum agente grava no Omie, aprova compra, publica programação ou mexe em conta. Revogar
          um acesso corta a leitura na hora. Desligar os agentes corta todos de uma vez.
        </p>
        <p>
          A chave de acesso aparece uma vez só, na criação. Guarde no cofre do Maestro. Se ela
          vazar, revogue e crie outra.
        </p>
      </ComoFunciona>

      {aviso && <Aviso nivel="info">{aviso}</Aviso>}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">Conectar um agente no Maestro</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <CampoCopiar
            id="endereco-mcp"
            rotulo="Endereço do MCP (URL)"
            valor={ENDERECO_MCP}
            aoCopiar={() => copiar(ENDERECO_MCP, 'Endereço')}
          />
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>Crie abaixo um acesso para o agente e copie a chave (aparece uma vez só).</li>
            <li>
              No Maestro, abra o agente, vá em <strong>Conectores</strong> e toque em{' '}
              <strong>Adicionar via URL</strong>.
            </li>
            <li>
              Tipo <strong>HTTP</strong>, cole o endereço acima e, em autenticação, escolha{' '}
              <strong>Token</strong> e cole a chave do agente.
            </li>
            <li>Os agentes só leem o sistema com “Agentes ligados”, no quadro abaixo.</li>
          </ol>
        </CardContent>
      </Card>

      {chaveNova && (
        <Card className="mb-6 border-warning/40">
          <CardHeader>
            <CardTitle className="text-base">Chave de acesso de {chaveNova.nome}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <Aviso nivel="atencao">
              Esta chave aparece só agora. Guarde no cofre do Maestro. Não mande por WhatsApp nem
              por e-mail.
            </Aviso>
            <CampoCopiar
              id="chave-nova"
              rotulo="Chave de acesso (Token)"
              valor={chaveNova.token}
              aoCopiar={() => copiar(chaveNova.token, 'Chave')}
            />
            <CampoCopiar
              id="endereco-mcp-chave"
              rotulo="Endereço do MCP (URL)"
              valor={ENDERECO_MCP}
              aoCopiar={() => copiar(ENDERECO_MCP, 'Endereço')}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() =>
                  copiar(
                    `Endereço do MCP (URL): ${ENDERECO_MCP}\nTipo: HTTP\nAutenticação: Token\nToken: ${chaveNova.token}`,
                    'Endereço e chave',
                  )
                }
              >
                Copiar endereço e chave
              </Button>
              <Button variant="outline" onClick={() => setChaveNova(null)}>
                Já guardei no cofre
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">Agentes ligados</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-3">
            <Selo estado={ligados ? 'ligado' : 'desligado'} />
            <span className="text-muted-foreground">
              {ligados
                ? 'Os agentes com acesso ligado conseguem ler o sistema.'
                : 'Nenhum agente lê o sistema agora.'}
            </span>
            <Confirmar
              titulo={ligados ? 'Desligar todos os agentes?' : 'Ligar os agentes?'}
              resumo={
                ligados
                  ? 'Todos os agentes do Maestro param de ler o sistema na hora. Os acessos continuam guardados.'
                  : 'Os agentes com acesso ligado voltam a ler o sistema.'
              }
              rotuloBotao={ligados ? 'Desligar' : 'Ligar'}
              onConfirmar={() =>
                agir(
                  () => salvarConfig({ agentes_ligados: !ligados }),
                  ligados ? 'Agentes desligados.' : 'Agentes ligados.',
                )
              }
            >
              <Button variant={ligados ? 'outline' : 'default'} size="sm">
                {ligados ? 'Desligar os agentes' : 'Ligar os agentes'}
              </Button>
            </Confirmar>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="teto-hora">Consultas por hora, por agente</Label>
              <Input
                id="teto-hora"
                type="number"
                inputMode="numeric"
                min={1}
                className="w-32"
                value={tetoHora}
                onChange={(e) => setTetoHora(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="teto-dia">Consultas por dia, por agente</Label>
              <Input
                id="teto-dia"
                type="number"
                inputMode="numeric"
                min={1}
                className="w-32"
                value={tetoDia}
                onChange={(e) => setTetoDia(e.target.value)}
              />
            </div>
            <Button
              variant="outline"
              disabled={!tetosValidos}
              onClick={() =>
                agir(
                  () =>
                    salvarConfig({
                      agentes_ligados: ligados,
                      teto_hora_por_acesso: horaNum,
                      teto_dia_por_acesso: diaNum,
                    }),
                  'Limites salvos.',
                )
              }
            >
              Salvar limites
            </Button>
          </div>
          {!tetosValidos && (
            <p className="text-xs text-muted-foreground">
              Use números inteiros. O limite do dia não pode ser menor que o da hora.
            </p>
          )}
        </CardContent>
      </Card>

      <Card className="mb-8">
        <CardHeader>
          <CardTitle className="text-base">Criar acesso para um agente</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div className="space-y-1 max-w-sm">
            <Label htmlFor="acesso-nome">Nome do agente</Label>
            <Input
              id="acesso-nome"
              placeholder="por exemplo, Guardião"
              maxLength={60}
              autoComplete="off"
              value={nome}
              onChange={(e) => setNome(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <p className="font-medium">O que ele pode ler</p>
            {caixasDeEscopo(grupos.leitura)}
          </div>

          {grupos.proposta.length > 0 && (
            <div className="space-y-2">
              <p className="font-medium">O que ele pode propor</p>
              <p className="text-xs text-muted-foreground">
                Proposta não executa nada: uma pessoa aceita ou recusa na tela de Propostas.
              </p>
              {caixasDeEscopo(grupos.proposta)}
            </div>
          )}

          <Button
            disabled={!nome.trim() || escolhidos.length === 0}
            onClick={async () => {
              const nomeAgente = nome.trim()
              const r = await agir(
                () => criarAcesso(nomeAgente, escolhidos),
                'Acesso criado. Copie a chave agora.',
              )
              if (r && typeof r === 'object' && typeof r.token === 'string') {
                setChaveNova({ nome: nomeAgente, token: r.token })
                setNome('')
                setEscolhidos([])
              }
            }}
          >
            Criar acesso
          </Button>
        </CardContent>
      </Card>

      <h2 className="text-xl font-semibold mb-2">Acessos</h2>
      {acessos.length === 0 && <p className="text-sm mb-8">Nenhum agente tem acesso ainda.</p>}
      {acessos.length > 0 && (
        <div className="mb-8 grid grid-cols-1 gap-3 lg:grid-cols-2">
          {acessos.map((a) => (
            <Card key={a.id}>
              <CardContent className="space-y-2 p-4 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="min-w-0 break-words font-medium">{a.nome}</p>
                  <Selo estado={estadoDoAcesso(a)} />
                </div>
                <div className="flex flex-wrap gap-1">
                  {a.escopos.map((e) => (
                    <Badge
                      key={e}
                      variant="outline"
                      className={tipoDoEscopo(e) === 'proposta' ? 'border-info/40 text-info' : ''}
                    >
                      {rotuloEscopo(e)}
                    </Badge>
                  ))}
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <dt>Chave termina em</dt>
                  <dd className="font-mono">{a.token_dica ? `…${a.token_dica}` : '—'}</dd>
                  <dt>Último uso</dt>
                  <dd>{quando(a.ultimo_uso)}</dd>
                  <dt>Consultas hoje</dt>
                  <dd>{numero(a.chamadas_hoje)}</dd>
                  <dt>Criado por</dt>
                  <dd className="break-words">{a.criado_por_nome || '—'}</dd>
                  {a.expira_em && (
                    <>
                      <dt>Vale até</dt>
                      <dd>{quando(a.expira_em)}</dd>
                    </>
                  )}
                  {a.revogado_em && (
                    <>
                      <dt>Revogado em</dt>
                      <dd>{quando(a.revogado_em)}</dd>
                    </>
                  )}
                </dl>
                {!a.revogado_em && (
                  <Confirmar
                    titulo={`Revogar o acesso de ${a.nome}?`}
                    resumo="O agente perde a leitura do sistema na hora. Para voltar, crie um acesso novo e troque a chave no Maestro."
                    rotuloBotao="Revogar"
                    onConfirmar={() => agir(() => revogarAcesso(a.id), 'Acesso revogado.')}
                  >
                    <Button variant="outline" size="sm">
                      Revogar acesso
                    </Button>
                  </Confirmar>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <h2 className="text-xl font-semibold mb-2">Últimas consultas dos agentes</h2>
      {chamadas === null && (
        <p className="text-sm text-muted-foreground">
          Não foi possível carregar as consultas agora.
        </p>
      )}
      {chamadas !== null && chamadas.length === 0 && (
        <p className="text-sm">Nenhuma consulta registrada ainda.</p>
      )}
      {chamadas !== null && chamadas.length > 0 && (
        <>
          <div className="space-y-2 md:hidden">
            {chamadas.map((c, i) => {
              const r = resultadoChamada(c.resultado)
              return (
                <div key={`${c.created}-${i}`} className="rounded-md border p-3 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium break-words">{c.acesso_nome}</p>
                      <p className="text-xs text-muted-foreground">
                        {rotuloFerramenta(c.ferramenta)}
                      </p>
                    </div>
                    <Selo estado={r.cor} rotulo={r.rotulo} />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {quando(c.created)} · {numero(c.linhas)} linha(s) · {numero(c.ms)} ms
                  </p>
                </div>
              )
            })}
          </div>
          <div className="hidden md:block">
            <Table className="w-full text-sm text-left">
              <TableHeader>
                <TableRow className="border-b text-xs text-muted-foreground">
                  <TableHead className="py-2 pr-3">Quando</TableHead>
                  <TableHead className="py-2 pr-3">Agente</TableHead>
                  <TableHead className="py-2 pr-3">Consulta</TableHead>
                  <TableHead className="py-2 pr-3">Resultado</TableHead>
                  <TableHead className="py-2 pr-3 text-right">Linhas</TableHead>
                  <TableHead className="py-2 text-right">Tempo</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {chamadas.map((c, i) => {
                  const r = resultadoChamada(c.resultado)
                  return (
                    <TableRow key={`${c.created}-${i}`} className="border-b">
                      <TableCell className="py-2 pr-3 whitespace-nowrap">
                        {quando(c.created)}
                      </TableCell>
                      <TableCell className="py-2 pr-3">{c.acesso_nome}</TableCell>
                      <TableCell className="py-2 pr-3">{rotuloFerramenta(c.ferramenta)}</TableCell>
                      <TableCell className="py-2 pr-3">
                        <Selo estado={r.cor} rotulo={r.rotulo} />
                      </TableCell>
                      <TableCell className="py-2 pr-3 text-right">{numero(c.linhas)}</TableCell>
                      <TableCell className="py-2 text-right">{numero(c.ms)} ms</TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </div>
  )
}

export default Agentes
