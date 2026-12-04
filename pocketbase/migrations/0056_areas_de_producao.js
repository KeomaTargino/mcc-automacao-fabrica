// pocketbase/migrations/0056_areas_de_producao.js — 04/12/2026, autorizada pelo dono.
// As telas de Planejamento, Parâmetros, Apontamentos e Conferências exigem áreas que o campo
// pcp_perfis.areas não aceitava (SPEC-4-001). Acrescenta as três opções. NÃO concede acesso a ninguém.
// Aditiva. Down: não faz nada, para não apagar área que o dono já tenha dado.
migrate(
  (app) => {
    const perfis = app.findCollectionByNameOrId('pcp_perfis')
    const campo = perfis.fields.getByName('areas')
    const valores = []
    for (const v of campo.values) valores.push(String(v))
    for (const v of ['planejamento', 'apontar_producao', 'conferir_expedicao']) {
      if (valores.indexOf(v) === -1) valores.push(v)
    }
    campo.values = valores
    campo.maxSelect = valores.length
    app.save(perfis)
  },
  () => {},
)
