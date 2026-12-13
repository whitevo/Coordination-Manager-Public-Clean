import React from 'react'
import { handleAssetError } from '@/lib/asset-recovery'
import { isTransientRecoveryError } from '@/lib/recovery'
import { Button } from './ui'

interface State {
  hasError: boolean
  recovering: boolean
}
const RETRY_DELAYS = [1000, 2000, 2000]

export default class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  state: State = { hasError: false, recovering: false }
  private attempts = 0
  private retryDeadline = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined

  static getDerivedStateFromError(): State {
    return { hasError: true, recovering: false }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('ErrorBoundary caught:', error, info.componentStack)
    if (handleAssetError(error)) return

    if (this.attempts === 0) this.retryDeadline = Date.now() + 5000
    const remaining = this.retryDeadline - Date.now()
    if (isTransientRecoveryError(error) && this.attempts < RETRY_DELAYS.length && remaining > 0) {
      const delay = Math.min(RETRY_DELAYS[this.attempts++], remaining)
      this.setState({ recovering: true })
      this.retryTimer = setTimeout(() => {
        this.setState({ hasError: false, recovering: false })
      }, delay)
    }
  }

  componentWillUnmount() {
    clearTimeout(this.retryTimer)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-background text-foreground p-8">
          <div className="text-center max-w-md space-y-4">
            <h1 className="text-2xl font-bold">{this.state.recovering ? 'Reconnecting...' : 'Something went wrong'}</h1>
            <p role={this.state.recovering ? 'status' : 'alert'} className="text-muted-foreground">
              {this.state.recovering
                ? 'Trying to recover this page. This may take a few seconds.'
                : 'This page could not recover. Try again, or reload the page. If you are offline, reconnect first.'}
            </p>
            {!this.state.recovering && (
              <div className="flex flex-col sm:flex-row justify-center gap-3">
                <Button intent="primary" className="min-h-11" onClick={() => {
                  this.attempts = 0
                  this.setState({ hasError: false, recovering: false })
                }}>Try again</Button>
                <Button emphasis="outline" className="min-h-11" onClick={() => window.location.reload()}>
                  Reload
                </Button>
              </div>
            )}
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
