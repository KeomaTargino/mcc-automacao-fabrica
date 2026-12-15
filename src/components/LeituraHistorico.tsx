import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import Aviso from '@/components/Aviso'
import pb from '@/lib/pocketbase/client'
import { obterPerfil } from '@/services/pcp-access'
import { mensagemDeErro, textoSeguro } from '@/lib/pcp/textos'
import { dataEHora } from '@/lib/pcp/formato'

// Leitura das vendas faturadas de um mês (SPEC-3-012; leitura 8 da SPEC-4-007). O primeiro clique do
// mês traz uma página, os seguintes até 5, uma por vez com pausa. Só leitura.
interface RespostaMes {
  pagina?: number
  total_paginas?: number
  completo?: boolean
  bloqueado?: boolean
  inconclusivo?: boolean
  motivo?: string
  proxima_tentativa?: string | null
}

type Resultado = { nivel: 'info' | 'atencao' | 'bloqueio'; texto: string }

const pausa = (ms: number) => new Promise((ok) => window.setTimeout(ok, ms))

const LeituraHistorico = () => {
  const [pode, setPode] = useState(false)
  const [mes, setMes] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [travado, setTravado] = useState(false)
  const [resultado, setResultado] = useState<Resultado | null>(null)

  useEffect(() => {
    obterPerfil()
      .then((r) => setPode(Boolean(r.perfil?.pode_atualizar_fontes)))
      .catch(() => setPode(false))
  }, [])

  if (!pode) return null

  const ler = async () => {
    setEnviando(true)
    const hora = () => dataEHora(new Date().toISOString())
    try {
      let quantas = 1
      for (let i = 0; i < quantas; i++) {
        if (i > 0) await pausa(2000)
        const r = (await pb.send('/backend/v1/pcp/vendas/carregar', {
          method: 'POST',
          body: { periodo: mes },
        })) as RespostaMes
        if (r.bloqueado || r.inconclusivo) {
          setTravado(true)
          const quando = r.proxima_tentativa
            ? `Próxima tentativa: ${dataEHora(r.proxima_tentativa)}.`
            : ''
          setResultado({
            nivel: r.bloqueado ? 'bloqueio' : 'atencao',
            texto: `${hora()}: a leitura parou. Não repita agora; avise. ${quando} ${textoSeguro(r.motivo ?? '', '')}`,
          })
          return
        }
        if (r.completo) {
          setResultado({
            nivel: 'info',
            texto: `${hora()}: ${mes} lido por inteiro. Escolha outro mês.`,
          })
          return
        }
        if (i === 0 && (r.pagina ?? 0) > 1) quantas = 5
        setResultado({
          nivel: 'info',
          texto: `${hora()}: ${mes}, página ${r.pagina ?? 0} de ${r.total_paginas ?? 0}. Pode continuar.`,
        })
      }
    } catch (e: any) {
      setTravado(true)
      setResultado({
        nivel: 'bloqueio',
        texto:
          e?.status === 403
            ? `${hora()}: ler o histórico exige a permissão de editar parâmetros.`
            : e?.status === 423
              ? `${hora()}: o Omie pediu para esperar; nada foi consultado. Avise.`
              : textoSeguro(
                  `${hora()}: ${mensagemDeErro(e)}`,
                  'Não foi possível ler agora. Avise.',
                ),
      })
    } finally {
      setEnviando(false)
    }
  }

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Ler as vendas de um mês no Omie</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Um mês por vez. O primeiro clique do mês lê uma página, para conferir; os seguintes leem
          até 5. Só vendas faturadas. Nada é gravado no Omie.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="block">
            Mês a ler
            <input
              type="month"
              className="block border rounded px-2 py-1 bg-background"
              value={mes}
              onChange={(e) => setMes(e.target.value)}
            />
          </label>
          <Button onClick={ler} disabled={!mes || enviando || travado}>
            {enviando ? 'Lendo…' : 'Ler o mês'}
          </Button>
        </div>
        {resultado && <Aviso nivel={resultado.nivel}>{resultado.texto}</Aviso>}
      </CardContent>
    </Card>
  )
}

export default LeituraHistorico
