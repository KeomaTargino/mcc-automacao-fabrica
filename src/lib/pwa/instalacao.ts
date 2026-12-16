// Convite para instalar o app (PWA). Guarda o pedido de instalação do navegador assim que ele
// chega — o evento `beforeinstallprompt` pode disparar antes de a tela montar — e diz qual convite
// mostrar: botão "Instalar" (Chrome, Edge, Android), passo a passo do iPhone (Safari não tem o
// pedido automático) ou passo a passo do menu do navegador (Android sem o pedido automático).

export type Plataforma = 'ios' | 'android' | 'desktop'
export type Convite = 'botao' | 'ios' | 'android_manual' | null

type EventoInstalacao = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const CHAVE_DISPENSA = 'pwa-convite-dispensado-em'
const CHAVE_INSTALADO = 'pwa-instalado'
export const DIAS_PARA_PERGUNTAR_DE_NOVO = 7

let pedido: EventoInstalacao | null = null
const ouvintes = new Set<() => void>()
const avisar = () => ouvintes.forEach((f) => f())

/** Liga a captura do pedido de instalação. Chamar uma vez, no início do app. */
export function iniciarCapturaInstalacao(): void {
  if (typeof window === 'undefined') return
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    pedido = e as EventoInstalacao
    avisar()
  })
  window.addEventListener('appinstalled', () => {
    pedido = null
    try {
      localStorage.setItem(CHAVE_INSTALADO, '1')
    } catch {
      // sem armazenamento: só não lembra
    }
    avisar()
  })
}

export const assinarInstalacao = (cb: () => void) => {
  ouvintes.add(cb)
  return () => {
    ouvintes.delete(cb)
  }
}

export const temPedidoDoNavegador = (): boolean => pedido !== null

/** Abre o pedido de instalação do navegador. Devolve true se a pessoa aceitou. */
export async function pedirInstalacao(): Promise<boolean> {
  if (!pedido) return false
  const p = pedido
  pedido = null
  await p.prompt()
  const escolha = await p.userChoice
  avisar()
  return escolha.outcome === 'accepted'
}

/** Plataforma pelo agente do navegador (iPad novo se apresenta como Mac com toque). */
export function plataformaDe(ua: string, toques: number): Plataforma {
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && toques > 1)) return 'ios'
  if (/android/i.test(ua)) return 'android'
  return 'desktop'
}

/** No iPhone só o Safari instala; Chrome e outros do iOS usam outro nome no agente. */
export function ehSafariIos(ua: string): boolean {
  return !/crios|fxios|edgios|opios|gsa\//i.test(ua)
}

/** Já está aberto como app instalado? */
export function rodandoInstalado(): boolean {
  if (typeof window === 'undefined') return false
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true
  let marcado = false
  try {
    marcado = localStorage.getItem(CHAVE_INSTALADO) === '1'
  } catch {
    marcado = false
  }
  return !!standalone || iosStandalone || marcado
}

/** A pessoa dispensou o convite há menos de 7 dias? */
export function dispensadoRecentemente(agora: number, dispensadoEm: string | null): boolean {
  const t = Number(dispensadoEm)
  if (!dispensadoEm || !Number.isFinite(t)) return false
  return agora - t < DIAS_PARA_PERGUNTAR_DE_NOVO * 86400000
}

export function dispensarConvite(): void {
  try {
    localStorage.setItem(CHAVE_DISPENSA, String(Date.now()))
  } catch {
    // sem armazenamento: o convite volta na próxima visita
  }
}

export function lerDispensa(): string | null {
  try {
    return localStorage.getItem(CHAVE_DISPENSA)
  } catch {
    return null
  }
}

/**
 * Qual convite mostrar. Regra pura (testada):
 * - instalado ou dispensado há menos de 7 dias → nada;
 * - navegador ofereceu o pedido → botão "Instalar";
 * - iPhone no Safari → passo a passo do iPhone (iPhone em outro navegador → nada: só o Safari instala);
 * - Android sem pedido depois da espera → passo a passo do menu do navegador;
 * - computador sem pedido → nada.
 */
export function conviteParaMostrar(s: {
  instalado: boolean
  dispensadoRecente: boolean
  temPedido: boolean
  plataforma: Plataforma
  safariIos: boolean
  esperouPedido: boolean
}): Convite {
  if (s.instalado || s.dispensadoRecente) return null
  if (s.temPedido) return 'botao'
  if (s.plataforma === 'ios') return s.safariIos ? 'ios' : null
  if (s.plataforma === 'android' && s.esperouPedido) return 'android_manual'
  return null
}
