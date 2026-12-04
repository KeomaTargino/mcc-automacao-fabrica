// pocketbase/migrations/0055_repara_listas_mistas.js — 04/12/2026, autorizada pelo dono.
// A 0054 pulou a lista que mistura códigos de letra e nomes: a 0028 leu o campo json com get()
// (que devolve bytes) e acrescentou nomes ao fim; a 0049 transformou os bytes em texto.
// Aqui os códigos voltam a ser a lista original e os nomes já gravados são mantidos.
// NÃO concede ação nova: `administrar_usuarios` nunca é devolvida. O que não decodificar fica.
// Down: não faz nada.
migrate(
  (app) => {
    let reparados = 0
    const perfis = app.findRecordsByFilter('pcp_perfis', '', 'created', 1000, 0)
    for (const perfil of perfis) {
      let mudou = false
      for (const campo of ['acoes', 'pontos']) {
        let lista = null
        try {
          lista = JSON.parse(perfil.getString(campo))
        } catch (_) {
          continue
        }
        if (!Array.isArray(lista)) continue
        const codigos = lista.filter((x) => /^\d{1,3}$/.test(String(x)))
        if (codigos.length < 2) continue
        const nomes = lista.filter((x) => !/^\d{1,3}$/.test(String(x)))
        let original = null
        try {
          original = JSON.parse(codigos.map((x) => String.fromCharCode(Number(x))).join(''))
        } catch (_) {
          continue
        }
        if (!Array.isArray(original)) continue
        const juntos = original.concat(nomes)
        if (!juntos.every((x) => typeof x === 'string' && /^[a-z_]+$/.test(x))) continue
        perfil.set(
          campo,
          juntos.filter((x, i) => x !== 'administrar_usuarios' && juntos.indexOf(x) === i),
        )
        mudou = true
      }
      if (mudou) {
        app.save(perfil)
        reparados += 1
      }
    }
    console.log('0055: perfis reparados=' + reparados + ' de ' + perfis.length)
  },
  () => {},
)
