import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import Aviso from '@/components/Aviso'
import pb from '@/lib/pocketbase/client'
import { obterPerfil } from '@/services/pcp-access'
import { mensagemDeErro, textoSeguro } from '@/lib/pcp/textos'
import { dataEHora } from '@/lib/pcp/formato'

// Leitura dos fornecedores no Omie (SPEC-3-003; leitura 3 da SPEC-4-007). Usa a mesma rota dos 90
// dias: o primeiro clique traz uma página, os seguintes até 5. Só leitura.
interface RespostaLeitura {
  parou: string
  pagina?: number
  total_paginas?: number
  documentos?: number
  incompletas?: number
  fora_da_janela?: number
  proxima_tentativa?: string | null
  falha?: { motivo: string; texto: string } | null
}

type Resultado = { nivel: 'info' | 'atencao' | 'bloqueio'; texto: string }

const PAUSA_MS = 15000

const LeituraFornecedores = () => {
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
      const r = (await pb.send('/backend/v1/pcp/leitura90', {
        method: 'POST',
        body: { recurso: 'fornecedores' },
      })) as RespostaLeitura
      const quando = r.proxima_tentativa ? dataEHora(r.proxima_tentativa) : 'mais tarde'
      const andamento = `página ${r.pagina ?? 0} de ${r.total_paginas ?? 0}`
      const neste = `Neste clique: ${r.documentos ?? 0} fornecedores, ${
        r.incompletas ?? 0
      } sem algum dado, ${r.fora_da_janela ?? 0} sem a marca de fornecedor (não guardados).`
      if (r.parou === 'fim_do_sublote') {
        setResultado({ nivel: 'info', texto: `${hora}: ${andamento}. ${neste} Pode continuar.` })
      } else if (r.parou === 'fim_da_lista') {
        setTravado(true)
        setResultado({
          nivel: 'info',
          texto: `${hora}: leitura completa (${andamento}). ${neste}`,
        })
      } else if (r.parou === 'bloqueio_omie' || r.parou === 'aguardando_guarda') {
        setTravado(true)
        setResultado({
          nivel: 'bloqueio',
          texto: `${hora}: o Omie bloqueou a leitura. Não tente de novo; avise. Próxima tentativa: ${quando}.`,
        })
      } else {
        setTravado(true)
        const onde = r.falha ? ` Resposta: ${r.falha.motivo} ${r.falha.texto}` : ''
        setResultado({
          nivel: 'atencao',
          texto: `${hora}: a leitura parou. Não repita agora; avise. Próxima tentativa: ${quando}.${onde}`,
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
      setEnviando(false)
      setEsperando(true)
    }
  }

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Ler os fornecedores do Omie</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          O primeiro clique lê uma página, para conferir; os seguintes leem até 5 e continuam de
          onde parou. Contatos e endereço do Omie não são guardados. Nada é gravado no Omie.
        </p>
        <Button onClick={ler} disabled={enviando || esperando || travado}>
          {enviando ? 'Lendo…' : esperando ? 'Aguarde alguns segundos' : 'Ler fornecedores'}
        </Button>
        {resultado && <Aviso nivel={resultado.nivel}>{resultado.texto}</Aviso>}
      </CardContent>
    </Card>
  )
}

export default LeituraFornecedores
