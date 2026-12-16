import pb from '@/lib/pocketbase/client'

// SPEC-4-008 — telas dos agentes: acessos do conector (só administrador) e propostas dos agentes.
// O servidor decide tudo: quem é administrador, quem decide cada proposta e o que o aceite cria.
// O token de um acesso volta UMA vez, na criação; a tela só o mostra e nunca o guarda.

export interface AcessoAgente {
  id: string
  nome: string
  escopos: string[]
  token_dica: string
  ligado: boolean
  expira_em: string | null
  ultimo_uso: string | null
  criado_por_nome: string
  revogado_em: string | null
  chamadas_hoje: number
}

export interface ConfigAgentes {
  agentes_ligados: boolean
  teto_hora_por_acesso: number
  teto_dia_por_acesso: number
}

export interface EscopoDisponivel {
  escopo: string
  ferramentas: string[]
}

export interface RespostaAcessos {
  itens: AcessoAgente[]
  config: ConfigAgentes
  escopos_disponiveis: EscopoDisponivel[]
}

export interface ChamadaAgente {
  acesso_nome: string
  ferramenta: string
  resultado: string
  linhas: number
  ms: number
  created: string
}

export type EstadoProposta = 'pendente' | 'aceita' | 'recusada' | 'expirada'

export interface FonteProposta {
  ferramenta?: string
  nome?: string
  periodo?: string
}

export interface PropostaAgente {
  id: string
  agente: string
  tipo: string
  conteudo: Record<string, unknown> | null
  motivo: string
  fontes: (FonteProposta | string)[] | null
  estado: EstadoProposta | string
  created: string
  decidido_por_nome: string | null
  decidido_em: string | null
  motivo_decisao: string | null
  rascunho_ref: string | null
  pode_decidir: boolean
}

/** Acessos dos agentes, interruptor geral, tetos e escopos que podem ser concedidos (só administrador). */
export const listarAcessos = () =>
  pb.send('/backend/v1/agentes/acessos', { method: 'GET' }) as Promise<RespostaAcessos>

/** Cria um acesso. O token volta só nesta resposta. */
export const criarAcesso = (nome: string, escopos: string[]) =>
  pb.send('/backend/v1/agentes/acessos', {
    method: 'POST',
    body: { nome, escopos },
  }) as Promise<{ id: string; token: string }>

/** Revoga um acesso: o agente perde a leitura na hora. */
export const revogarAcesso = (id: string) =>
  pb.send(`/backend/v1/agentes/acessos/${encodeURIComponent(id)}/revogar`, {
    method: 'POST',
  }) as Promise<{ ok: boolean }>

/** Liga ou desliga todos os agentes e ajusta os tetos de uso. */
export const salvarConfig = (config: {
  agentes_ligados: boolean
  teto_hora_por_acesso?: number
  teto_dia_por_acesso?: number
}) =>
  pb.send('/backend/v1/agentes/config', { method: 'POST', body: config }) as Promise<{
    ok: boolean
    config: ConfigAgentes
  }>

/** Últimas chamadas dos agentes ao sistema (auditoria). */
export const listarChamadas = (limite = 50) =>
  pb.send(`/backend/v1/agentes/chamadas?limite=${limite}`, { method: 'GET' }) as Promise<{
    itens: ChamadaAgente[]
  }>

/** Propostas que a pessoa pode ver, por estado. O servidor diz em cada uma se ela pode decidir. */
export const listarPropostas = (estado: EstadoProposta) =>
  pb.send(`/backend/v1/agentes/propostas?estado=${estado}`, { method: 'GET' }) as Promise<{
    itens: PropostaAgente[]
  }>

/** Aceita ou recusa uma proposta. Recusar exige motivo. Aceitar cria só rascunho. */
export const decidirProposta = (id: string, decisao: 'aceitar' | 'recusar', motivo: string) =>
  pb.send(`/backend/v1/agentes/propostas/${encodeURIComponent(id)}/decidir`, {
    method: 'POST',
    body: { decisao, motivo },
  }) as Promise<{ ok: boolean; estado: string; rascunho_ref?: string | null }>
