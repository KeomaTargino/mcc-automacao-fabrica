// pocketbase/migrations/0052_fecha_regras_e_auditoria.js — 23/11/2026
// Correções de segurança, aditivas e reversíveis (nenhuma conta, senha ou dado é tocado):
//  1. pcp_parametros: as regras de API estavam vazias (''), que no PocketBase significa ABERTO a
//     qualquer pessoa, sem login. Passam a null (só o servidor, pelos hooks /backend/v1/pcp/parametros*).
//  2. users: o cadastro público (createRule '') é fechado (null). As contas nascem pela tela Usuários
//     (hook pcp_usuarios) ou por migration; ninguém se cadastra sozinho.
//  3. pcp_usuarios_historico: registro de quem criou conta, mudou perfil ou redefiniu senha.
//     Regras null; só o hook grava e lê. Nunca guarda senha.
// Down: devolve as regras anteriores e remove a coleção de histórico.

migrate(
  (app) => {
    const params = app.findCollectionByNameOrId('pcp_parametros')
    params.listRule = null
    params.viewRule = null
    params.createRule = null
    params.updateRule = null
    params.deleteRule = null
    app.save(params)

    const users = app.findCollectionByNameOrId('_pb_users_auth_')
    users.createRule = null
    app.save(users)

    try {
      app.findCollectionByNameOrId('pcp_usuarios_historico')
      return // já existe: idempotente
    } catch (_) {}
    app.save(
      new Collection({
        name: 'pcp_usuarios_historico',
        type: 'base',
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          { name: 'ator', type: 'text', required: true },
          { name: 'alvo', type: 'text' },
          { name: 'acao', type: 'text', required: true },
          { name: 'detalhe', type: 'json', maxSize: 20000 },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        ],
        indexes: [
          'CREATE INDEX `idx_pcp_usuarios_historico_alvo` ON `pcp_usuarios_historico` (alvo)',
        ],
      }),
    )
  },
  (app) => {
    const params = app.findCollectionByNameOrId('pcp_parametros')
    params.listRule = ''
    params.viewRule = ''
    params.createRule = ''
    params.updateRule = ''
    params.deleteRule = ''
    app.save(params)

    const users = app.findCollectionByNameOrId('_pb_users_auth_')
    users.createRule = ''
    app.save(users)

    try {
      app.delete(app.findCollectionByNameOrId('pcp_usuarios_historico'))
    } catch (_) {}
  },
)
