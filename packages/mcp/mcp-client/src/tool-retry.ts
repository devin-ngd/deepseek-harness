/** Bounded retry for explicitly configured read-only MCP tools. @module */

import { ProtocolError, SdkHttpError } from '@modelcontextprotocol/client'

/** Operator-confirmed read-only tools and optional server-specific JSON-RPC errors. */
export interface ReadOnlyToolRetry {
  /** Raw upstream tool names whose calls can be repeated. */
  tools: string[]
  /** JSON-RPC errors this deployment permits retrying for those tools. */
  protocolCodes?: number[]
}

/**
 * Retry one failed request on the same live connection within its original deadline.
 * @param send - send the same read-only request with the supplied remaining budget.
 * @param timeoutMs - total request budget in milliseconds.
 * @param signal - caller or connection cancellation.
 * @param protocolCodes - explicitly admitted server-specific error codes.
 * @returns the initial or retried tool result.
 */
export async function retryReadOnlyTool<T>(
  send: (timeoutMs: number) => Promise<T>, timeoutMs: number, signal: AbortSignal, protocolCodes: readonly number[] = [],
): Promise<T> {
  const deadline = performance.now() + timeoutMs
  try {
    return await send(timeoutMs)
  } catch (error) {
    signal.throwIfAborted()
    const retryable = SdkHttpError.isInstance(error)
      ? error.status === 502 || error.status === 503 || error.status === 504
      : ProtocolError.isInstance(error) && protocolCodes.includes(error.code)
    const remaining = Math.floor(deadline - performance.now())
    if (!retryable || remaining < 1) throw error
    return send(remaining)
  }
}
