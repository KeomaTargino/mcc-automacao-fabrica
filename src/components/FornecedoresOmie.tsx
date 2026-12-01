import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { dataEHora } from '@/lib/pcp/formato'
import type { RespostaFornecedores } from '@/services/pcp-compras'

// Fornecedores lidos do Omie (SPEC-3-003 CA-3-09), cada um com o prazo e os contatos do sistema.
const MOSTRAR = 30

const FornecedoresOmie = ({
  dados,
  aoEscolher,
}: {
  dados: RespostaFornecedores
  aoEscolher: (codigo: string) => void
}) => {
  const [busca, setBusca] = useState('')
  const lista = dados.do_omie ?? []
  if (lista.length === 0) return null

  const termo = busca.trim().toLowerCase()
  const achados = lista.filter(
    (f) =>
      !termo || `${f.codigo} ${f.razao_social} ${f.nome_fantasia}`.toLowerCase().includes(termo),
  )

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Fornecedores do Omie ({lista.length})</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {dados.lido_em && (
          <p className="text-muted-foreground">Lidos em {dataEHora(dados.lido_em)}.</p>
        )}
        <Input
          className="max-w-sm"
          placeholder="Buscar por nome ou código"
          aria-label="Buscar fornecedor por nome ou código"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
        />
        <p className="text-muted-foreground">
          Mostrando {Math.min(achados.length, MOSTRAR)} de {achados.length}.
        </p>
        <ul className="space-y-2">
          {achados.slice(0, MOSTRAR).map((f) => {
            const nosso = dados.itens.find((i) => i.fornecedor === f.codigo)
            return (
              <li key={f.codigo} className="rounded-md border px-3 py-2 break-words space-y-1">
                <p className="font-medium">
                  {f.nome_fantasia || f.razao_social}
                  {f.ativo ? '' : ' (inativo no Omie)'}
                </p>
                <p className="text-muted-foreground">
                  {f.razao_social} · código {f.codigo}
                  {f.cnpj ? ` · CNPJ ${f.cnpj}` : ''}
                </p>
                <p>
                  Prazo de entrega:{' '}
                  {nosso && nosso.prazo_entrega_dias !== null
                    ? `${nosso.prazo_entrega_dias} dias`
                    : 'não informado'}{' '}
                  · Contatos: {nosso ? nosso.contatos.length : 0}
                </p>
                {dados.pode_editar && (
                  <Button size="sm" variant="outline" onClick={() => aoEscolher(f.codigo)}>
                    Preencher contatos e prazo
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      </CardContent>
    </Card>
  )
}

export default FornecedoresOmie
