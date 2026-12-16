import { useEffect, useState, useSyncExternalStore } from 'react'
import { Download, Share, EllipsisVertical, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  assinarInstalacao,
  conviteParaMostrar,
  dispensadoRecentemente,
  dispensarConvite,
  ehSafariIos,
  lerDispensa,
  pedirInstalacao,
  plataformaDe,
  rodandoInstalado,
  temPedidoDoNavegador,
} from '@/lib/pwa/instalacao'

// Convite para instalar o app, mostrado assim que a pessoa entra no site (inclusive no login).
// Some se o app já está instalado ou se a pessoa tocou em "Agora não" (volta depois de 7 dias).
// Não usa notificação do sistema: é um aviso na própria página, que não pede permissão.

const ESPERA_PEDIDO_MS = 4000

export default function ConviteInstalar() {
  const temPedido = useSyncExternalStore(assinarInstalacao, temPedidoDoNavegador, () => false)
  const [esperouPedido, setEsperouPedido] = useState(false)
  const [fechado, setFechado] = useState(false)
  const [instalando, setInstalando] = useState(false)

  useEffect(() => {
    const t = window.setTimeout(() => setEsperouPedido(true), ESPERA_PEDIDO_MS)
    return () => window.clearTimeout(t)
  }, [])

  if (fechado) return null
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const convite = conviteParaMostrar({
    instalado: rodandoInstalado(),
    dispensadoRecente: dispensadoRecentemente(Date.now(), lerDispensa()),
    temPedido,
    plataforma: plataformaDe(
      ua,
      typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0,
    ),
    safariIos: ehSafariIos(ua),
    esperouPedido,
  })
  if (!convite) return null

  const agoraNao = () => {
    dispensarConvite()
    setFechado(true)
  }

  const instalar = async () => {
    setInstalando(true)
    try {
      const aceitou = await pedirInstalacao()
      if (aceitou) setFechado(true)
    } finally {
      setInstalando(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-label="Instalar o app"
      className="fixed inset-x-2 bottom-2 z-[60] mx-auto max-w-md rounded-lg border bg-card p-4 text-card-foreground shadow-lg sm:inset-x-auto sm:right-4 sm:bottom-4"
      style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
    >
      <button
        type="button"
        onClick={agoraNao}
        aria-label="Fechar"
        className="absolute right-2 top-2 rounded p-1 text-muted-foreground hover:text-foreground"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
      <div className="flex items-start gap-3 pr-6">
        <img
          src="/icons/icon-192.png"
          alt=""
          width={40}
          height={40}
          className="h-10 w-10 shrink-0 rounded-md"
        />
        <div className="min-w-0 space-y-1">
          <p className="font-semibold">Instale o app no seu celular</p>
          {convite === 'botao' && (
            <p className="text-sm text-muted-foreground">
              Abre direto da tela inicial, em tela cheia, sem procurar o link.
            </p>
          )}
          {convite === 'ios' && (
            <p className="text-sm text-muted-foreground">
              Toque em{' '}
              <Share className="inline h-4 w-4 align-text-bottom" aria-label="Compartilhar" /> na
              barra do Safari e depois em <strong>Adicionar à Tela de Início</strong>.
            </p>
          )}
          {convite === 'android_manual' && (
            <p className="text-sm text-muted-foreground">
              Toque no menu{' '}
              <EllipsisVertical className="inline h-4 w-4 align-text-bottom" aria-label="menu" /> do
              navegador e depois em <strong>Instalar app</strong> ou{' '}
              <strong>Adicionar à tela inicial</strong>.
            </p>
          )}
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={agoraNao}>
          Agora não
        </Button>
        {convite === 'botao' && (
          <Button size="sm" onClick={instalar} disabled={instalando}>
            <Download className="mr-1 h-4 w-4" aria-hidden="true" />
            Instalar
          </Button>
        )}
      </div>
    </div>
  )
}
