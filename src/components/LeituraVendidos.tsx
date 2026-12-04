import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import Aviso from '@/components/Aviso'
import pb from '@/lib/pocketbase/client'
import { obterPerfil } from '@/services/pcp-access'
import { mensagemDeErro, textoSeguro } from '@/lib/pcp/textos'
import { dataEHora } from '@/lib/pcp/formato'

// Produtos que venderam nos 90 dias e não vieram na leitura do catálogo (SPEC-3-001). Um clique,
// no máximo 20 consultas; acrescenta ao catálogo em uso. Só leitura: nada é gravado no Omie.
interface RespostaVendidos {
  parou: string
  incluidos?: string[]
  sem_cadastro?: number
  conflitos?: string[]
  restantes?: number
  proxima_tentativa?: string | null
  falha?: { motivo: string; texto: string } | null
}

type Resultado = { nivel: 'info' | 'atencao' | 'bloqueio'; texto: string }

const LeituraVendidos = () => {
  const [pode, setPode] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [feito, setFeito] = useState(false)
  const [resultado, setResultado] = useState<Resultado | null>(null)

  useEffect(() => {
    obterPerfil()
      .then((r) => setPode(Boolean(r.perfil?.pode_atualizar_fontes)))
      .catch(() => setPode(false))
  }, [])

  if (!pode) return null

  const ler = async () => {
    setEnviando(true)
    const hora = dataEHora(new Date().toISOString())
    try {
      const r = (await pb.send('/backend/v1/pcp/catalogo/vendidos', {
        method: 'POST',
        body: {},
      })) as RespostaVendidos
      const quando = r.proxima_tentativa ? dataEHora(r.proxima_tentativa) : 'mais tarde'
      if (r.parou === 'fim') {
        const incluidos = r.incluidos ?? []
        const conflitos = r.conflitos ?? []
        setResultado({
          nivel: conflitos.length ? 'atencao' : 'info',
          texto: `${hora}: ${incluidos.length} produto(s) incluído(s)${
            incluidos.length ? `: ${incluidos.join(', ')}` : ''
          }. Sem cadastro no Omie: ${r.sem_cadastro ?? 0}. Faltam consultar: ${r.restantes ?? 0}.${
            conflitos.length
              ? ` Código repetido, não incluído: ${conflitos.join(', ')}. Avise.`
              : ''
          }`,
        })
      } else if (r.parou === 'bloqueio_omie' || r.parou === 'aguardando_guarda') {
        setResultado({
          nivel: 'bloqueio',
          texto: `${hora}: o Omie bloqueou a leitura. Não tente de novo; avise. Próxima tentativa: ${quando}.`,
        })
      } else {
        const onde = r.falha ? ` Resposta: ${r.falha.motivo} ${r.falha.texto}` : ''
        setResultado({
          nivel: 'atencao',
          texto: `${hora}: a leitura parou. Não repita agora; avise. Próxima tentativa: ${quando}.${onde}`,
        })
      }
    } catch (e: any) {
      setResultado({
        nivel: 'bloqueio',
        texto: textoSeguro(`${hora}: ${mensagemDeErro(e)}`, 'Não foi possível ler agora. Avise.'),
      })
    } finally {
      setEnviando(false)
      setFeito(true)
    }
  }

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">
          Incluir produtos vendidos que faltam no catálogo
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Consulta no Omie, um a um, os produtos que venderam nos últimos 90 dias lidos e não estão
          no catálogo (até 20 por vez). Depois de ler o catálogo inteiro de novo, repita este passo.
          Nada é gravado no Omie.
        </p>
        <Button onClick={ler} disabled={enviando || feito}>
          {enviando ? 'Lendo…' : 'Incluir os que faltam'}
        </Button>
        {resultado && <Aviso nivel={resultado.nivel}>{resultado.texto}</Aviso>}
      </CardContent>
    </Card>
  )
}

export default LeituraVendidos
