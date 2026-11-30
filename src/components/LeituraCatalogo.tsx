import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import Aviso from '@/components/Aviso'
import pb from '@/lib/pocketbase/client'
import { obterPerfil } from '@/services/pcp-access'
import { mensagemDeErro, textoSeguro } from '@/lib/pcp/textos'
import { dataEHora } from '@/lib/pcp/formato'

// Leitura do catálogo do Omie, 20 produtos por clique (SPEC-4-007, leitura 1; rota da SPEC-3-001).
// O servidor continua de onde parou, guarda o bloqueio e só troca o catálogo quando a lista inteira
// foi lida. Aqui: um sub-lote por vez, pausa de 15 s entre cliques e trava depois de bloqueio ou erro.
// Só leitura: nada é gravado no Omie.
interface RespostaLeitura {
  ok: boolean
  parou: string
  consultados?: number
  encontrados?: number
  nao_encontrados?: number
  feitos?: number
  total?: number
  proxima_tentativa?: string | null
  lote_ativado?: boolean
  falha?: { codigo: string; motivo: string; texto: string } | null
}

type Resultado = { nivel: 'info' | 'atencao' | 'bloqueio'; texto: string }

const PAUSA_MS = 15000

const LeituraCatalogo = () => {
  const [pode, setPode] = useState(false)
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
    const t = window.setTimeout(() => setEsperando(false), PAUSA_MS)
    return () => window.clearTimeout(t)
  }, [esperando])

  if (!pode) return null

  const ler = async () => {
    setEnviando(true)
    const hora = dataEHora(new Date().toISOString())
    try {
      const r = (await pb.send('/backend/v1/pcp/catalogo/sync', {
        method: 'POST',
        body: { tamanho: 20 },
      })) as RespostaLeitura
      const andamento = `${r.feitos ?? 0} de ${r.total ?? 0} produtos lidos`
      const quando = r.proxima_tentativa ? dataEHora(r.proxima_tentativa) : 'mais tarde'
      if (r.parou === 'fim_do_sublote') {
        setResultado({
          nivel: 'info',
          texto: `${hora}: ${andamento}. Neste lote: ${r.encontrados ?? 0} encontrados e ${
            r.nao_encontrados ?? 0
          } sem cadastro. Pode ler o próximo.`,
        })
      } else if (r.parou === 'fim_da_lista') {
        setTravado(true)
        setResultado({
          nivel: 'info',
          texto: `${hora}: leitura completa (${r.total ?? 0} produtos). O catálogo novo está em uso.`,
        })
      } else if (r.parou === 'bloqueio_omie' || r.parou === 'aguardando_guarda') {
        setTravado(true)
        setResultado({
          nivel: 'bloqueio',
          texto: `${hora}: o Omie bloqueou a leitura. Não tente de novo; avise. Próxima tentativa: ${quando}.`,
        })
      } else {
        setTravado(true)
        const onde = r.falha
          ? ` Produto ${r.falha.codigo}. Resposta: ${r.falha.motivo} ${r.falha.texto}`
          : ''
        setResultado({
          nivel: 'atencao',
          texto: `${hora}: a leitura parou por uma falha do Omie (${andamento}). Não repita agora; avise. Próxima tentativa: ${quando}.${onde}`,
        })
      }
    } catch (e: any) {
      setTravado(true)
      setResultado({
        nivel: 'bloqueio',
        texto: textoSeguro(`${hora}: ${mensagemDeErro(e)}`, 'Não foi possível ler agora. Avise.'),
      })
    } finally {
      setEnviando(false)
      setEsperando(true)
    }
  }

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Ler o catálogo do Omie (20 produtos por vez)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Cada clique lê os próximos 20 produtos e continua de onde parou. O catálogo atual só é
          trocado quando a lista inteira for lida. Nada é gravado no Omie.
        </p>
        <Button onClick={ler} disabled={enviando || esperando || travado}>
          {enviando ? 'Lendo…' : esperando ? 'Aguarde alguns segundos' : 'Ler os próximos 20'}
        </Button>
        {resultado && <Aviso nivel={resultado.nivel}>{resultado.texto}</Aviso>}
      </CardContent>
    </Card>
  )
}

export default LeituraCatalogo
