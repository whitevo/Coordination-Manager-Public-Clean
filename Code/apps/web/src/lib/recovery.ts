export function isTransientRecoveryError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const response = 'response' in error ? error.response : undefined
  const status = 'status' in error ? error.status :
    typeof response === 'object' && response !== null && 'status' in response ? response.status : undefined
  if (typeof status === 'number') return status >= 500
  const code = 'code' in error ? error.code : undefined
  const name = 'name' in error ? error.name : undefined
  const message = 'message' in error ? error.message : undefined
  return code === 'ERR_NETWORK' || code === 'ECONNABORTED' || code === 'ETIMEDOUT' ||
    name === 'TimeoutError' || name === 'AuthRetryableFetchError' ||
    (typeof message === 'string' && /network error|failed to fetch|load failed|timed out|timeout|ERR_HTTP2_PROTOCOL_ERROR/i.test(message))
}

export async function withRecoveryTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DOMException('Session recovery timed out', 'TimeoutError')), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
