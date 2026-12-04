// pocketbase/migrations/0054_repara_listas_de_permissao.js — 04/12/2026, autorizada pelo dono.
// `acoes` e `pontos` de alguns perfis ficaram gravados como o código de cada letra da lista
// original ("91","34",...). Esta migration só decodifica de volta o que já estava gravado.
// NÃO concede ação nova: `administrar_usuarios` é retirada do que for decodificado.
// Lê com getString (o texto do campo); o que não decodificar por inteiro fica como está.
// Down: não faz nada (não há por que voltar ao formato estragado).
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
        let decodificou = false
        // pode ter sido codificado mais de uma vez
        for (let volta = 0; volta < 3; volta++) {
          if (!Array.isArray(lista) || lista.length < 2) break
          if (!lista.every((x) => /^\d{1,3}$/.test(String(x)))) break
          try {
            lista = JSON.parse(lista.map((x) => String.fromCharCode(Number(x))).join(''))
            decodificou = true
          } catch (_) {
            decodificou = false
            break
          }
        }
        if (!decodificou || !Array.isArray(lista)) continue
        if (!lista.every((x) => typeof x === 'string' && /^[a-z0-9_]+$/.test(x))) continue
        perfil.set(
          campo,
          lista.filter((x) => x !== 'administrar_usuarios'),
        )
        mudou = true
      }
      if (mudou) {
        app.save(perfil)
        reparados += 1
      }
    }
    console.log('0054: perfis reparados=' + reparados + ' de ' + perfis.length)
  },
  () => {},
)
