import { ProtocolError, SdkErrorCode, SdkHttpError } from '@modelcontextprotocol/client'
import { expect, it, vi } from 'vitest'
import { retryReadOnlyTool } from '../src/tool-retry.ts'

const proxyError = new ProtocolError(-32001, 'opaque upstream error')

it('retries the configured proxy failure once within the original deadline', async () => {
  const send = vi.fn<(timeout: number) => Promise<string>>()
    .mockRejectedValueOnce(proxyError)
    .mockResolvedValueOnce('search results')
  await expect(retryReadOnlyTool(send, 1000, new AbortController().signal, [-32001])).resolves.toBe('search results')
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1]![0]).toBeLessThan(1000)
})

it('returns the second failure without another request', async () => {
  const send = vi.fn().mockRejectedValue(proxyError)
  await expect(retryReadOnlyTool(send, 1000, new AbortController().signal, [-32001])).rejects.toBe(proxyError)
  expect(send).toHaveBeenCalledTimes(2)
})

it.each([
  proxyError,
  new SdkHttpError(SdkErrorCode.ClientHttpAuthentication, 'unauthorized', { status: 401 }),
  new ProtocolError(-32602, 'invalid params'),
])('preserves failures outside the retry policy (%s)', async (error) => {
  const send = vi.fn().mockRejectedValue(error)
  await expect(retryReadOnlyTool(send, 1000, new AbortController().signal)).rejects.toBe(error)
  expect(send).toHaveBeenCalledTimes(1)
})

it('observes cancellation before the retry', async () => {
  const controller = new AbortController()
  const send = vi.fn(async () => {
    controller.abort()
    throw proxyError
  })
  await expect(retryReadOnlyTool(send, 1000, controller.signal, [-32001])).rejects.toBe(controller.signal.reason)
  expect(send).toHaveBeenCalledTimes(1)
})
