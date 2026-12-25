/** Reconnect a saved device without replaying messages or changing its pairing. */
import type { CleanupScheduler } from '../integration/connection-lifetime.ts'

/** Platform-owned connection actions; disconnect must cancel an in-flight connection attempt. */
export interface AutomaticConnectionPort {
  available(): boolean
  connected(): boolean
  /** When set, let a stale direct channel expire before dialing this route. */
  readonly relayKey?: string
  /** Minimum spacing between cellular attempts, counting time already spent dialing. */
  readonly relayAttemptMs?: number
  /** A negative TCP check postpones WSS without spending an authenticated attempt. */
  relayReady?(): Promise<boolean>
  /** Current route identity, or undefined while the network is changing. */
  networkKey?(): Promise<string | undefined>
  connect(): Promise<void>
  disconnect(): Promise<void>
  failed(): void
}

/** One foreground/app lifetime owns one retry timer and one connection attempt. */
export class AutomaticConnection {
  private wanted = false
  private pending: Promise<void> | undefined
  private stopTimer: () => void = () => {}
  private stopping: Promise<void> | undefined
  private generation = 0
  private dialAfter = 0
  private failures = 0
  private missedProbes = 0
  private link: string | undefined
  constructor(private readonly port: AutomaticConnectionPort, private readonly scheduler: CleanupScheduler, private readonly retryDelayMs: number) {
    const spacing = port.relayAttemptMs
    if (spacing !== undefined && (!Number.isSafeInteger(spacing) || spacing <= 0 || spacing > 0x7fffffff)) throw new Error('invalid relay spacing')
    if (!Number.isSafeInteger(retryDelayMs) || retryDelayMs <= 0 || retryDelayMs > 0x7fffffff) throw new Error('invalid reconnect interval')
  }
  private schedule(): void {
    this.stopTimer()
    if (this.wanted) this.stopTimer = this.scheduler.after(this.retryDelayMs, () => { void this.attempt().catch(error => { void error; this.port.failed() }) })
  }
  private attempt(): Promise<void> {
    if (this.pending !== undefined) return this.pending
    if (!this.wanted || !this.port.available()) { this.schedule(); return Promise.resolve() }
    const generation = this.generation
    const operation = Promise.resolve().then(async () => {
      if (!this.wanted) return
      const current = await this.port.networkKey?.()
      if (!this.wanted || generation !== this.generation || !this.port.available()) return
      const relay = this.port.relayKey
      if (relay !== undefined && current !== undefined && current !== this.link) {
        this.failures = 0
        this.missedProbes = 0
        const retirementTicks = this.port.relayReady === undefined ? 5 : 4
        this.dialAfter = current === relay && this.link !== undefined ? Date.now() + retirementTicks * this.retryDelayMs : 0
      }
      if (this.port.connected()) {
        if (current === undefined) return
        if (this.link === undefined) this.link = current
        if (current === this.link) return
        // Give the previous desktop channel time to retire before the next dial.
        await this.port.disconnect()
        if (relay !== undefined) this.link = current
        return
      }
      if (relay !== undefined) {
        if (current === undefined && this.link !== undefined) return
        this.link = current
        if (Date.now() < this.dialAfter) return
        if (current === relay && this.port.relayReady !== undefined) {
          // Occasionally let NetworkKit try its own address selection even if the probe disagrees.
          if (this.missedProbes < 5) {
            const ready = await this.port.relayReady()
            if (!this.wanted || generation !== this.generation || !this.port.available()) return
            if (!ready) { this.missedProbes++; return }
            if (await this.port.networkKey?.() !== current) return
            if (!this.wanted || generation !== this.generation || !this.port.available()) return
          }
          this.missedProbes = 0
        }
      } else this.link = current
      const started = Date.now()
      try {
        await this.port.connect()
        this.failures = 0
        this.dialAfter = 0
      } catch (error) {
        if (relay !== undefined) {
          this.failures = Math.min(this.failures + 1, 4)
          this.dialAfter = current === relay && this.port.relayAttemptMs !== undefined
            ? started + this.port.relayAttemptMs
            : Date.now() + this.retryDelayMs * 3 * 2 ** (this.failures - 1)
        }
        throw error
      }
    }).finally(() => { if (this.pending === operation) this.pending = undefined; this.schedule() })
    this.pending = operation
    return operation
  }
  /** @returns after the immediate saved-device attempt; transient failures still retain the retry timer. */
  start(): Promise<void> { const generation = ++this.generation; this.wanted = true; return this.stopping === undefined ? this.attempt() : this.stopping.then(() => generation === this.generation && this.wanted ? this.attempt() : undefined) }
  /** @returns after cancellation and release; a manual stop never schedules another attempt. */
  stop(): Promise<void> {
    if (this.stopping !== undefined) return this.stopping
    this.generation++; this.wanted = false; this.stopTimer()
    const pending = this.pending
    this.stopping = (async () => {
      const results = await Promise.allSettled([Promise.resolve().then(() => this.port.disconnect()), pending])
      if (pending !== undefined) await this.port.disconnect()
      if (results[0]?.status === 'rejected') throw results[0].reason
    })().finally(() => { this.stopping = undefined })
    return this.stopping
  }
}
