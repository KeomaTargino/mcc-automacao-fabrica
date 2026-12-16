import { WifiOff } from 'lucide-react'
import { useOnline } from '@/hooks/use-online'

// Faixa de aviso mostrada quando o aparelho está sem conexão. Os dados só carregam com a rede.
export default function IndicadorOffline() {
  const online = useOnline()
  if (online) return null
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 bg-warning px-4 py-2 text-sm text-warning-foreground"
    >
      <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>Sem conexão. Os dados aparecem de novo quando a internet voltar.</span>
    </div>
  )
}
