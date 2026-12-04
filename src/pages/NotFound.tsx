/* 404 Page - Displays when a user attempts to access a non-existent route - translate to the language of the user */
import { Link, useLocation } from 'react-router-dom'
import { useEffect } from 'react'
import { Button } from '@/components/ui/button'

const NotFound = () => {
  const location = useLocation()

  useEffect(() => {
    console.error('404 Error: User attempted to access non-existent route:', location.pathname)
  }, [location.pathname])

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4">
      <div className="text-center">
        <h1 className="text-3xl font-bold mb-4 text-foreground">Página não encontrada</h1>
        <p className="text-xl text-muted-foreground mb-6" data-subtitulo>
          Esta página não existe ou foi movida.
        </p>
        <Button asChild>
          <Link to="/">Voltar ao início</Link>
        </Button>
      </div>
    </div>
  )
}

export default NotFound
