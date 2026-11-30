import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import Aviso from '@/components/Aviso'
import pb from '@/lib/pocketbase/client'
import { obterPerfil } from '@/services/pcp-access'
import { mensagemDeErro, textoSeguro } from '@/lib/pcp/textos'
import { dataEHora } from '@/lib/pcp/formato'

// Teste de leitura do Omie com UM produto (SPEC-4-007, primeira chamada depois da liberação). Só aparece
// para quem pode atualizar as fontes. Não grava nada no Omie. Depois de um clique o botão espera 60
// segundos; depois de bloqueio ou recusa ele não é liberado de novo nesta tela.
interface RespostaTeste {
  ok: boolean
  parou?: string
  proxima_tentativa?: string
  resultados?: {
    codigo: string
    estado: 'ok' | 'nao_encontrado' | 'erro_acesso'
    pendencia?: string
    linha?: { descricao: string; unidade: string | null }
  }[]
}

type Resultado = { nivel: 'info' | 'atencao' | 'bloqueio'; texto: string }

const TesteOmie = () => {
  const [pode, setPode] = useState(false)
  const [codigo, setCodigo] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [esperando, setEsperando] = useState(false)
  const [travado, setTravado] = useState(false)
  const [resultado, setResultado] = useState<Resultado | null>(null)

  useEffect(() => {
    obterPerfil()
      .then((r) => setPode(Boolean(r.perfil?.pode_atualizar_fontes)))
      .catch(() => setPode(false))
  }, [])

  useEffect(() => {
    if (!esperando) return
    const t = window.setTimeout(() => setEsperando(false), 60000)
    return () => window.clearTimeout(t)
  }, [esperando])

  if (!pode) return null

  const testar = async () => {
    setEnviando(true)
    setResultado(null)
    const hora = dataEHora(new Date().toISOString())
    try {
      const r = (await pb.send('/backend/v1/pcp/catalogo/dirigido', {
        method: 'POST',
        body: { codigos: [codigo.trim()] },
      })) as RespostaTeste
      if (r.parou === 'aguardando_guarda') {
        setTravado(true)
        setResultado({
          nivel: 'bloqueio',
          texto: `Houve um bloqueio há pouco. Não consultei. Próxima tentativa: ${
            r.proxima_tentativa ? dataEHora(r.proxima_tentativa) : 'mais tarde'
          }.`,
        })
        return
      }
      const item = r.resultados?.[0]
      if (item?.estado === 'ok' && item.linha) {
        setResultado({
          nivel: 'info',
          texto: `${hora}: o Omie respondeu. Produto ${item.codigo} — ${item.linha.descricao} (unidade: ${
            item.linha.unidade || 'sem informação'
          }).`,
        })
      } else if (item?.estado === 'erro_acesso') {
        setTravado(true)
        setResultado({
          nivel: 'bloqueio',
          texto: `${hora}: o Omie recusou ou bloqueou a consulta. Não tente de novo; anote a hora e avise.`,
        })
      } else {
        setTravado(true)
        setResultado({
          nivel: 'atencao',
          texto: `${hora}: o Omie não devolveu o produto. Pode ser código errado ou recusa do Omie. Não repita; avise com a hora.`,
        })
      }
    } catch (e: any) {
      setResultado({
        nivel: 'bloqueio',
        texto: textoSeguro(`${hora}: ${mensagemDeErro(e)}`, 'Não foi possível testar agora.'),
      })
    } finally {
      setEnviando(false)
      setEsperando(true)
    }
  }

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Testar a leitura do Omie (1 produto)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Digite o código de um produto que existe no Omie. O teste só lê: nada é gravado no Omie.
        </p>
        <div className="flex flex-wrap gap-2">
          <Input
            className="max-w-xs"
            placeholder="Código do produto"
            aria-label="Código do produto para o teste"
            value={codigo}
            onChange={(e) => setCodigo(e.target.value)}
          />
          <Button onClick={testar} disabled={!codigo.trim() || enviando || esperando || travado}>
            {enviando ? 'Consultando…' : 'Testar o Omie'}
          </Button>
        </div>
        {resultado && <Aviso nivel={resultado.nivel}>{resultado.texto}</Aviso>}
      </CardContent>
    </Card>
  )
}

export default TesteOmie
