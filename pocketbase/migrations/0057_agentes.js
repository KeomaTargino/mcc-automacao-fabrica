// Migration 0057 — conector dos agentes (SPEC-4-008, CA-4-36 a CA-4-41)
// Aditiva e reversível; cinco coleções novas com as 5 regras null (só o servidor, pelos hooks
// /backend/v1/agentes/*, lê e grava). Não altera nem apaga nenhum registro existente.
// - pcp_agentes_config: registro único com o interruptor geral (nasce DESLIGADO) e os tetos.
// - pcp_agentes_acessos: um acesso por agente; token só como sha256 (mostrado uma vez); dono_usuario
//   é o admin que criou (o MCP confere a cada chamada que ele continua admin).
// - pcp_agentes_chamadas: auditoria de cada chamada (só inclusão).
// - pcp_agentes_propostas: propostas dos agentes; mesma (acesso, chave) nunca duplica.
// - pcp_previsoes_semana: previsão de referência gravada toda segunda (uma por semana e produto).
migrate(
  (app) => {
    const criar = (nome, campos, indices) => {
      try {
        app.findCollectionByNameOrId(nome)
        return
      } catch (_) {}
      app.save(
        new Collection({
          name: nome,
          type: 'base',
          listRule: null,
          viewRule: null,
          createRule: null,
          updateRule: null,
          deleteRule: null,
          indexes: indices,
          fields: campos.concat([
            { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
            { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
          ]),
        }),
      )
    }
    criar(
      'pcp_agentes_config',
      [
        { name: 'agentes_ligados', type: 'bool' },
        { name: 'teto_hora_por_acesso', type: 'number' },
        { name: 'teto_dia_por_acesso', type: 'number' },
        { name: 'alterado_por', type: 'text' },
      ],
      [],
    )
    criar(
      'pcp_agentes_acessos',
      [
        { name: 'nome', type: 'text', required: true },
        { name: 'escopos', type: 'json', maxSize: 5000 },
        { name: 'token_hash', type: 'text', required: true },
        { name: 'token_dica', type: 'text' },
        { name: 'ligado', type: 'bool' },
        { name: 'expira_em', type: 'date' },
        { name: 'ultimo_uso', type: 'date' },
        { name: 'dono_usuario', type: 'text', required: true },
        { name: 'criado_por', type: 'text' },
        { name: 'revogado_em', type: 'date' },
        { name: 'revogado_por', type: 'text' },
      ],
      [
        'CREATE UNIQUE INDEX idx_pcp_agentes_acessos_nome ON pcp_agentes_acessos (nome)',
        'CREATE UNIQUE INDEX idx_pcp_agentes_acessos_hash ON pcp_agentes_acessos (token_hash)',
      ],
    )
    criar(
      'pcp_agentes_chamadas',
      [
        { name: 'acesso', type: 'text' },
        { name: 'ferramenta', type: 'text' },
        { name: 'filtros', type: 'json', maxSize: 4000 },
        { name: 'resultado', type: 'text' },
        { name: 'linhas', type: 'number' },
        { name: 'ms', type: 'number' },
      ],
      ['CREATE INDEX idx_pcp_agentes_chamadas_acesso ON pcp_agentes_chamadas (acesso, created)'],
    )
    criar(
      'pcp_agentes_propostas',
      [
        { name: 'acesso', type: 'text', required: true },
        { name: 'acesso_nome', type: 'text' },
        { name: 'tipo', type: 'text', required: true },
        { name: 'chave', type: 'text', required: true },
        { name: 'conteudo', type: 'json', maxSize: 100000 },
        { name: 'motivo', type: 'text' },
        { name: 'fontes', type: 'json', maxSize: 5000 },
        { name: 'estado', type: 'text' },
        { name: 'decidido_por', type: 'text' },
        { name: 'decidido_em', type: 'date' },
        { name: 'motivo_decisao', type: 'text' },
        { name: 'rascunho_ref', type: 'text' },
      ],
      [
        'CREATE UNIQUE INDEX idx_pcp_agentes_propostas_chave ON pcp_agentes_propostas (acesso, chave)',
        'CREATE INDEX idx_pcp_agentes_propostas_estado ON pcp_agentes_propostas (estado, tipo)',
      ],
    )
    criar(
      'pcp_previsoes_semana',
      [
        { name: 'semana', type: 'text', required: true },
        { name: 'produto', type: 'text', required: true },
        { name: 'codigo', type: 'text' },
        { name: 'unidade', type: 'text' },
        { name: 'media_diaria_90d', type: 'number' },
        { name: 'projecao_7d', type: 'number' },
        { name: 'pedidos_firmes', type: 'json', maxSize: 100 }, // null = não aprovado / fonte não ligada (número vazio viraria 0)
        { name: 'demanda_alvo', type: 'json', maxSize: 100 }, // null = não aprovado / fonte não ligada (número vazio viraria 0)
        { name: 'margem', type: 'json', maxSize: 100 }, // null = não aprovado / fonte não ligada (número vazio viraria 0)
        { name: 'margem_aprovada', type: 'bool' },
        { name: 'metodo', type: 'text' },
        { name: 'lote_vendas_ref', type: 'text' },
        { name: 'gerado_em', type: 'date' },
      ],
      [
        'CREATE UNIQUE INDEX idx_pcp_previsoes_semana ON pcp_previsoes_semana (semana, produto, unidade)',
      ],
    )
    // registro único de configuração: nasce DESLIGADO
    const col = app.findCollectionByNameOrId('pcp_agentes_config')
    let existe = false
    try {
      existe = app.findRecordsByFilter('pcp_agentes_config', '', '', 1, 0).length > 0
    } catch (_) {}
    if (!existe) {
      const r = new Record(col)
      r.set('agentes_ligados', false)
      r.set('teto_hora_por_acesso', 120)
      r.set('teto_dia_por_acesso', 600)
      r.set('alterado_por', 'migration 0057')
      app.save(r)
    }
  },
  (app) => {
    for (const nome of [
      'pcp_previsoes_semana',
      'pcp_agentes_propostas',
      'pcp_agentes_chamadas',
      'pcp_agentes_acessos',
      'pcp_agentes_config',
    ]) {
      try {
        app.delete(app.findCollectionByNameOrId(nome))
      } catch (_) {
        // coleção já inexistente: down idempotente
      }
    }
  },
)
