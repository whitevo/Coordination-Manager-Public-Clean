import { useContext, useEffect, useRef } from 'react'
import { UNSAFE_NavigationContext } from 'react-router-dom'

type HistoryMethod = (...args: unknown[]) => void

interface PatchableNavigator {
  push: HistoryMethod
  replace: HistoryMethod
  go?: HistoryMethod
}

/**
 * Intercepts in-app navigation (Link clicks, navigate(), navigate(-1)) while
 * `shouldBlock` is true. The app uses a declarative <BrowserRouter>, where
 * useBlocker is unavailable, so the router's navigator methods are wrapped
 * instead. `onBlocked` receives a `proceed` callback that performs the
 * original navigation. Browser back/forward and tab close are not covered;
 * pair with a beforeunload handler for the latter.
 */
export function useNavigationGuard(shouldBlock: boolean, onBlocked: (proceed: () => void) => void): void {
  const { navigator } = useContext(UNSAFE_NavigationContext)
  const shouldBlockRef = useRef(shouldBlock)
  const onBlockedRef = useRef(onBlocked)
  shouldBlockRef.current = shouldBlock
  onBlockedRef.current = onBlocked

  useEffect(() => {
    const target = navigator as unknown as PatchableNavigator
    const originals: Partial<Record<keyof PatchableNavigator, HistoryMethod>> = {}
    const methods: Array<keyof PatchableNavigator> = ['push', 'replace', 'go']

    for (const name of methods) {
      const original = target[name]
      if (typeof original !== 'function') continue
      originals[name] = original
      target[name] = (...args: unknown[]) => {
        const run = () => original.apply(target, args)
        if (!shouldBlockRef.current) {
          run()
          return
        }
        onBlockedRef.current(run)
      }
    }

    return () => {
      for (const name of methods) {
        const original = originals[name]
        if (original) target[name] = original
      }
    }
  }, [navigator])
}
