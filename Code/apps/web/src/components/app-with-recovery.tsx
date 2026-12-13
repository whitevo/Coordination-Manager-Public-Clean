import { useEffect } from 'react'
import App from '@/App'
import { markAppReady } from '@/lib/asset-recovery'
import { useAuth } from '@/contexts/AuthContext'
import { Button } from './ui'

export default function AppWithRecovery() {
  const { user, isLoading, initializationError, retrySession } = useAuth()
  useEffect(() => {
    if (!isLoading && (!initializationError || user)) markAppReady()
  }, [isLoading, initializationError, user])

  if (!user && (isLoading || initializationError)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background text-foreground p-6">
        <div className="text-center max-w-md space-y-4">
          <h1 className="text-xl font-semibold">{isLoading ? 'Reconnecting...' : 'Unable to reconnect'}</h1>
          <p role={isLoading ? 'status' : 'alert'} className="text-muted-foreground">
            {isLoading ? 'Restoring your session. This may take a few seconds.' : initializationError}
          </p>
          {!isLoading && (
            <div className="flex flex-col sm:flex-row justify-center gap-3">
              <Button intent="primary" className="min-h-11" onClick={retrySession}>Try again</Button>
              <Button emphasis="outline" className="min-h-11" onClick={() => window.location.reload()}>Reload</Button>
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <>
      {initializationError && (
        <div role="alert" className="bg-background text-foreground p-3 flex flex-wrap items-center justify-center gap-3">
          <p>{initializationError}</p>
          <Button emphasis="outline" className="min-h-11" onClick={retrySession}>Try again</Button>
        </div>
      )}
      <App />
    </>
  )
}
