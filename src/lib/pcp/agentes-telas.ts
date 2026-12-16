/**
 * Telas dos agentes — SPEC-4-008 (CA-4-36, CA-4-38): rótulos e regras de exibição.
 *
 * Só texto e visibilidade. Quem é administrador, quem decide cada proposta e o que o aceite cria são
 * decididos pelo servidor; aqui só se escolhe o que mostrar no menu e como escrever cada código na
 * língua da operação (nenhum código interno aparece na tela, CA-4-15).
 */

/** Ações que decidem algum tipo de proposta (mostram "Propostas" no menu da pessoa). */
export const ACOES_QUE_DECIDEM = [
  'editar_programacao',
  'editar_requisicao',
  'tratar_alerta',
  'validar_loop',
] as const

/** Administrador = perfil com a área painel e a ação administrar_usuarios (mesma regra de Usuários). */
export function ehAdministrador(
  areas: string[] | null | undefined,
  acoes: string[] | null | undefined,
): boolean {
  return (areas ?? []).includes('painel') && (acoes ?? []).includes('administrar_usuarios')
}

/** A pessoa decide algum tipo de proposta? */
export function decideAlgumaProposta(acoes: string[] | null | undefined): boolean {
  const minhas = acoes ?? []
  return ACOES_QUE_DECIDEM.some((a) => minhas.includes(a))
}

/** Nome de cada ferramenta do conector, na língua da operação. */
export const ROTULO_FERRAMENTA: Record<string, string> = {
  painel_resumo: 'Resumo do painel',
  fontes_saude: 'Situação das leituras',
  estoque_posicao: 'Posição de estoque',
  cobertura_estoque: 'Dias de estoque',
  cadastro_faltante: 'Cadastro que falta no Omie',
  vendas_semanais: 'Vendas por semana',
  previsao_referencia: 'Previsão de referência',
  erro_previsao: 'Erro da previsão',
  parametros_estado: 'Parâmetros que faltam',
  sugestoes_estado: 'Situação das sugestões',
  programacao_atual: 'Programação publicada',
  producao_estado: 'Produção planejada e conferida',
  compras_abertas: 'Compras em aberto',
  entregas_compra: 'Entregas de compra',
  historico_precos: 'Histórico de preços',
  necessidade_insumos: 'Necessidade de insumos',
  recebimentos_pendentes: 'Recebimentos pendentes',
  pedidos_fila: 'Fila de faturamento',
  pedidos_parados: 'Pedidos parados',
  intencao_loja_online: 'Pedidos não pagos da loja on-line',
  alertas_abertos: 'Alertas abertos',
  alertas_historico: 'Histórico dos alertas',
  loop_medicao: 'Medida das metas',
  perguntas_assistente: 'Perguntas ao assistente',
  seguranca_resumo: 'Resumo dos acessos',
  propor_programacao: 'Propor programação',
  propor_requisicao: 'Propor requisição',
  propor_mensagem_fornecedor: 'Propor mensagem ao fornecedor',
  propor_tratamento_alerta: 'Propor tratamento de alerta',
  propor_veredito_loop: 'Propor resultado de meta',
  propostas_minhas: 'Ver as próprias propostas',
  cron_previsao: 'Registro semanal da previsão',
}

export const rotuloFerramenta = (codigo: string): string =>
  ROTULO_FERRAMENTA[codigo] ?? 'outra consulta'

/** Nome de cada escopo que um acesso pode receber. */
export const ROTULO_ESCOPO: Record<string, string> = {
  'ler:painel': 'Painel e situação das leituras',
  'ler:estoque': 'Estoque',
  'ler:vendas': 'Vendas e previsão',
  'ler:pcp': 'Planejamento e produção',
  'ler:compras': 'Compras',
  'ler:recebimento': 'Recebimento',
  'ler:pedidos': 'Pedidos e faturamento',
  'ler:alertas': 'Alertas',
  'ler:loops': 'Metas acompanhadas',
  'ler:seguranca': 'Acessos e segurança',
  'propor:pcp': 'Propor programação',
  'propor:compras': 'Propor compras e mensagens a fornecedor',
  'propor:alertas': 'Propor tratamento de alertas',
  'propor:loops': 'Propor resultado das metas',
}

export const rotuloEscopo = (codigo: string): string => ROTULO_ESCOPO[codigo] ?? 'outra permissão'

/** Escopo só de leitura ou que cria proposta. */
export const tipoDoEscopo = (codigo: string): 'leitura' | 'proposta' =>
  codigo.startsWith('propor:') ? 'proposta' : 'leitura'

/** Tipo de proposta na língua da operação. */
export const ROTULO_TIPO_PROPOSTA: Record<string, string> = {
  programacao: 'Programação da semana',
  requisicao: 'Requisição de compra',
  mensagem_fornecedor: 'Mensagem ao fornecedor',
  tratamento_alerta: 'Tratamento de alerta',
  veredito_loop: 'Resultado de meta',
}

export const rotuloTipoProposta = (tipo: string): string =>
  ROTULO_TIPO_PROPOSTA[tipo] ?? 'Outra proposta'

/** Onde fica o rascunho criado pelo aceite (a mensagem ao fornecedor não cria rascunho). */
export const DESTINO_RASCUNHO: Record<string, { rota: string; rotulo: string } | null> = {
  programacao: { rota: '/planejamento', rotulo: 'Planejamento' },
  requisicao: { rota: '/requisicoes', rotulo: 'Requisições' },
  tratamento_alerta: { rota: '/alertas', rotulo: 'Alertas' },
  veredito_loop: { rota: '/alertas/loop', rotulo: 'Ciclo de revisão dos alertas' },
  mensagem_fornecedor: null,
}

/** Quem decide cada tipo, para quem só vê a proposta. */
export const QUEM_DECIDE: Record<string, string> = {
  programacao: 'quem edita a programação',
  requisicao: 'quem edita as requisições de compra',
  mensagem_fornecedor: 'quem edita as requisições de compra',
  tratamento_alerta: 'quem trata os alertas',
  veredito_loop: 'quem valida as metas',
}

/** Resultado de uma chamada do agente: rótulo e estado usado só para a cor do selo. */
export const RESULTADO_CHAMADA: Record<string, { rotulo: string; cor: string }> = {
  ok: { rotulo: 'Respondida', cor: 'ok' },
  sem_acesso: { rotulo: 'Sem acesso', cor: 'bloqueado' },
  erro: { rotulo: 'Erro', cor: 'falhou' },
  limite: { rotulo: 'Limite atingido', cor: 'atencao' },
}

export const resultadoChamada = (codigo: string) =>
  RESULTADO_CHAMADA[codigo] ?? { rotulo: 'outro resultado', cor: 'neutro' }

/** Chave de um campo do conteúdo de proposta → rótulo legível (sem sublinhado nem código). */
export function rotuloCampo(chave: string): string {
  const conhecidos: Record<string, string> = {
    semana: 'Semana',
    insumo: 'Insumo',
    produto: 'Produto',
    quantidade: 'Quantidade',
    unidade: 'Unidade',
    fornecedor: 'Fornecedor',
    pedido: 'Pedido',
    texto: 'Texto',
    alerta: 'Alerta',
    acao: 'Ação sugerida',
    ciclo: 'Ciclo',
    medida: 'Medida',
    recomendacao: 'Recomendação',
    conta: 'Conta feita',
    por_que: 'Por quê',
    dia: 'Dia',
    recurso: 'Recurso',
  }
  if (conhecidos[chave]) return conhecidos[chave]
  const t = chave.replace(/_/g, ' ').trim()
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Campo'
}

/** Data e hora curtas em São Paulo (ou travessão). */
export function quando(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(String(iso).replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Nome de cada meta acompanhada (o código interno da meta não aparece na tela). */
export const ROTULO_META: Record<string, string> = {
  'LOOP-01': 'Meta dos alertas críticos tratados',
  'LOOP-02': 'Meta das perguntas prioritárias respondidas',
  'LOOP-03': 'Meta do erro da previsão',
}

export const rotuloMeta = (codigo: unknown): string =>
  ROTULO_META[
    String(codigo ?? '')
      .trim()
      .toUpperCase()
  ] ?? 'Outra meta'

/** Onde abrir o rascunho de uma proposta aceita; a meta das perguntas tem tela própria. */
export function destinoRascunho(
  tipo: string,
  conteudo: Record<string, unknown> | null | undefined,
): { rota: string; rotulo: string } | null {
  if (tipo === 'veredito_loop') {
    const meta = String(conteudo?.loop ?? '').toUpperCase()
    if (meta === 'LOOP-02')
      return { rota: '/assistente/loop', rotulo: 'Ciclo de perguntas do assistente' }
    if (meta === 'LOOP-01') return { rota: '/alertas/loop', rotulo: 'Ciclo de revisão dos alertas' }
    return null
  }
  return DESTINO_RASCUNHO[tipo] ?? null
}
