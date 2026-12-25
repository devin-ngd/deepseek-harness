/** Phone-side reuse of the last verified desktop Session directory, so an unchanged catalogue poll carries only its hash. */
import { deviceCatalogReply, deviceSessionDirectory, type DeviceCatalogReply, type DeviceSessionDirectory } from './device-session-directory.ts'
import { TransportError } from './wire.ts'

/** Carrier `metadata` request; `catalogHash` is omitted for desktops that predate directory reuse. */
export type DeviceCatalogRequest = { readonly method: 'metadata'; readonly argument: null; readonly catalogHash?: string | null }
/** Verified directory, and whether it differs from the directory this cache returned before. */
export interface DeviceCatalogRead { readonly directory: DeviceSessionDirectory; readonly changed: boolean }
interface DeviceCatalogEntry { readonly desktopId: string; readonly catalogHash: string | null; readonly directory: DeviceSessionDirectory; readonly text: string }

/** Last directory of one native page. It survives reconnects to the same desktop and is dropped by `clear`. */
export class DeviceCatalogCache {
  private last: DeviceCatalogEntry | undefined
  /**
   * @param desktopId - desktop the verified connection belongs to.
   * @param call - unary carrier request on that connection.
   * @returns a reader for that connection that offers the retained hash. When the first offer fails with `unknown-outcome` and a plain request then succeeds, the reader sends plain requests for the rest of the connection.
   */
  reader(desktopId: string, call: (request: DeviceCatalogRequest) => Promise<unknown>): () => Promise<DeviceCatalogRead> {
    let accepted: boolean | undefined
    const plain = async () => this.remember(desktopId, null, deviceSessionDirectory(await call({ method: 'metadata', argument: null }), desktopId))
    return async () => {
      if (accepted === false) return plain()
      const previous = this.current(desktopId), offered = previous?.catalogHash ?? null
      let reply: DeviceCatalogReply
      try { reply = deviceCatalogReply(await call({ method: 'metadata', argument: null, catalogHash: offered }), desktopId) }
      catch (error) {
        // Desktops that predate directory reuse reject the extra request field, and the phone RPC reports that as unknown-outcome.
        if (accepted !== undefined || !(error instanceof TransportError) || error.code !== 'unknown-outcome') throw error
        const read = await plain()
        accepted = false
        return read
      }
      accepted = true
      if (reply.directory !== null) return this.remember(desktopId, reply.catalogHash, reply.directory)
      if (previous === undefined || reply.catalogHash !== offered) throw new Error('device catalogue reuse denied')
      return { directory: previous.directory, changed: false }
    }
  }
  /** Drop the retained directory; the next read requests it in full. */
  clear(): void { this.last = undefined }
  private current(desktopId: string): DeviceCatalogEntry | undefined { return this.last?.desktopId === desktopId ? this.last : undefined }
  private remember(desktopId: string, catalogHash: string | null, directory: DeviceSessionDirectory): DeviceCatalogRead {
    const text = JSON.stringify(directory), changed = text !== this.current(desktopId)?.text
    this.last = { desktopId, catalogHash, directory, text }
    return { directory, changed }
  }
}
