// Copia texto para a área de transferência. Tenta o jeito moderno do navegador e, quando ele é
// bloqueado (prévia dentro de iframe, página sem HTTPS, navegador antigo), usa o jeito antigo com uma
// caixa de texto selecionada. Devolve true se copiou.
export async function copiarTexto(texto: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(texto)
      return true
    }
  } catch {
    // bloqueado: tenta o jeito antigo
  }
  try {
    const caixa = document.createElement('textarea')
    caixa.value = texto
    caixa.setAttribute('readonly', '')
    caixa.style.position = 'fixed'
    caixa.style.top = '0'
    caixa.style.left = '0'
    caixa.style.opacity = '0'
    document.body.appendChild(caixa)
    caixa.focus()
    caixa.select()
    caixa.setSelectionRange(0, texto.length)
    const ok = document.execCommand('copy')
    document.body.removeChild(caixa)
    return ok
  } catch {
    return false
  }
}
