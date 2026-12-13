export function usesCompletionTokens(provider: string, model: string): boolean {
  return provider === 'openai' && /^(?:gpt-[56](?:[.-]|$)|o[134](?:[.-]|$))/i.test(model)
}
