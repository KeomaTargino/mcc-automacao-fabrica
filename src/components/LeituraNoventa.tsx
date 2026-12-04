import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import Aviso from '@/components/Aviso'
import pb from '@/lib/pocketbase/client'
import { obterPerfil } from '@/services/pcp-access'
import { mensagemDeErro, textoSeguro } from '@/lib/pcp/textos'
import { dataEHora } from '@/lib/pcp/formato'

// Leitura dos 90 dias no Omie (SPEC-3-001 CA-3-03; leitura 2 da SPEC-4-007). A primeira chamada de
// cada tipo traz uma página, para conferir; as seguintes trazem até 5. O servidor continua de onde
// parou. Só leitura: nada é gravado no Omie.
interface RespostaLeitura {
  ok: boolean
  parou: string
  de?: string
  ate?: string
  pagina?: number
  total_paginas?: number
  documentos?: number
  linhas?: number
  incompletas?: number
  fora_da_janela?: number
  proxima_tentativa?: string | null
  falha?: { pagina: number; motivo: string; texto: string } | null
}

type Resultado = { nivel: 'info' | 'atencao' | 'bloqueio'; texto: string }

const TIPOS = [
  { id: 'vendas_90d', nome: 'Vendas' },
  { id: 'producao_90d', nome: 'Produção' },
  { id: 'compras_receber', nome: 'Compras a chegar' },
]

const PAUSA_MS = 15000

const LeituraNoventa = () => {
  const [pode, setPode] = useState(false)
  const [enviando, setEnviando] = useState('')
  const [esperando, setEsperando] = useState(false)
  const [travado, setTravado] = useState(false)
  const [completos, setCompletos] = useState<string[]>([])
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

  const ler = async (id: string, nome: string) => {
    setEnviando(id)
    const hora = dataEHora(new Date().toISOString())
    try {
      const r = (await pb.send('/backend/v1/pcp/leitura90', {
        method: 'POST',
        body: { recurso: id },
      })) as RespostaLeitura
      const quando = r.proxima_tentativa ? dataEHora(r.proxima_tentativa) : 'mais tarde'
      const andamento = `página ${r.pagina ?? 0} de ${r.total_paginas ?? 0}`
      const neste = `Neste clique: ${r.documentos ?? 0} documentos, ${r.linhas ?? 0} itens, ${
        r.incompletas ?? 0
      } itens sem algum dado, ${r.fora_da_janela ?? 0} fora do período.`
      if (r.parou === 'fim_do_sublote') {
        setResultado({
          nivel: 'info',
          texto: `${hora} · ${nome}: ${andamento}. ${neste} Pode continuar.`,
        })
      } else if (r.parou === 'fim_da_lista') {
        setCompletos((c) => [...c, id])
        setResultado({
          nivel: 'info',
          texto: `${hora} · ${nome}: leitura completa (${andamento}). ${neste}`,
        })
      } else if (r.parou === 'bloqueio_omie' || r.parou === 'aguardando_guarda') {
        setTravado(true)
        setResultado({
          nivel: 'bloqueio',
          texto: `${hora} · ${nome}: o Omie bloqueou a leitura. Não tente de novo; avise. Próxima tentativa: ${quando}.`,
        })
      } else if (r.parou === 'sem_total_de_paginas') {
        setTravado(true)
        setResultado({
          nivel: 'atencao',
          texto: `${hora} · ${nome}: o Omie não informou o total de páginas. Não repita; avise. ${neste}`,
        })
      } else {
        setTravado(true)
        const onde = r.falha ? ` Resposta: ${r.falha.motivo} ${r.falha.texto}` : ''
        setResultado({
          nivel: 'atencao',
          texto: `${hora} · ${nome}: a leitura parou. Não repita agora; avise. Próxima tentativa: ${quando}.${onde}`,
        })
      }
    } catch (e: any) {
      setTravado(true)
      setResultado({
        nivel: 'bloqueio',
        texto:
          e?.status === 409
            ? `${hora}: uma leitura ainda está em andamento. Aguarde 1 minuto, atualize a página e continue.`
            : textoSeguro(`${hora}: ${mensagemDeErro(e)}`, 'Não foi possível ler agora. Avise.'),
      })
    } finally {
      setEnviando('')
      setEsperando(true)
    }
  }

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Ler os últimos 90 dias no Omie</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Um tipo por vez. O primeiro clique de cada tipo lê só uma página, para conferir; os
          seguintes leem até 5 e continuam de onde parou. Nada é gravado no Omie. Os números das
          sugestões abaixo ainda não usam esta leitura.
        </p>
        <div className="flex flex-wrap gap-2">
          {TIPOS.map((t) => (
            <Button
              key={t.id}
              variant="outline"
              onClick={() => ler(t.id, t.nome)}
              disabled={Boolean(enviando) || esperando || travado || completos.includes(t.id)}
            >
              {enviando === t.id
                ? 'Lendo…'
                : completos.includes(t.id)
                  ? `${t.nome}: completo`
                  : `Ler ${t.nome.toLowerCase()}`}
            </Button>
          ))}
        </div>
        {esperando && !travado && (
          <p className="text-muted-foreground">Aguarde alguns segundos para o próximo clique.</p>
        )}
        {resultado && <Aviso nivel={resultado.nivel}>{resultado.texto}</Aviso>}
      </CardContent>
    </Card>
  )
}

export default LeituraNoventa
