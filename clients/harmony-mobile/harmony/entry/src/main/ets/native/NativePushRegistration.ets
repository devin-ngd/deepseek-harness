/** Push Kit registration for paired users: notification authorization, push token delivery to the desktop and sanitized status. The token never reaches a log, view or state variable. */
import { BusinessError } from '@kit.BasicServicesKit'
import { common } from '@kit.AbilityKit'
import { notificationManager } from '@kit.NotificationKit'
import { pushService } from '@kit.PushKit'

/** Fixed, token-free status vocabulary; every value is a locale key suffix rendered by the page. */
export type NativePushState = 'idle' | 'authorizing' | 'denied' | 'registering' | 'registered'
  | 'desktop-offline' | 'network-unavailable' | 'push-not-activated' | 'region-blocked' | 'device-unsupported' | 'service-unavailable' | 'failed'

/** Read-only status the page may display; no field can carry a token, a token length or exception text. */
export interface NativePushStatus { state: NativePushState; notificationEnabled: boolean }

/** Outcome of one token delivery over the authenticated device carrier: the desktop confirmed storage, no connection was open, or the desktop refused. */
export type NativePushRegistrationResult = 'registered' | 'desktop-offline' | 'rejected'

/** @param error - Push Kit BusinessError. @returns fixed status; the code is reported only through this vocabulary. */
function pushState(error: BusinessError): NativePushState {
  switch (error.code) {
    case 1000900011: return 'network-unavailable'
    case 1000900010:
    case 1000900012: return 'push-not-activated'
    case 1000900013: return 'region-blocked'
    case 1000900014: return 'device-unsupported'
    case 1000900008: return 'service-unavailable'
    default: return 'failed'
  }
}

/**
 * The phone obtains the token only after the user authorizes notifications, then hands it to the desktop through the
 * already-authenticated encrypted device carrier. HarmonyOS NEXT Developer Beta2 and later derive the Push Kit client
 * identity from the signed application, so no project metadata is read or required here.
 */
export class NativePushRegistration {
  private readonly publish: (status: NativePushStatus) => void
  private readonly log: (line: string) => void
  private readonly register: (token: string) => Promise<NativePushRegistrationResult>
  private status: NativePushStatus = { state: 'idle', notificationEnabled: false }
  private busy: boolean = false
  constructor(publish: (status: NativePushStatus) => void, log: (line: string) => void, register: (token: string) => Promise<NativePushRegistrationResult>) { this.publish = publish; this.log = log; this.register = register }
  /** @returns The current sanitized status; never a token or a token length. */
  current(): NativePushStatus { return this.status }
  /**
   * Re-reads notification enablement without prompting. A revoked permission downgrades a registered device to denied; an
   * unchanged permission keeps the previous state, so a foreground refresh never reports a wrong success or failure.
   * @param context - Ability context of the running module.
   */
  refresh(context: common.UIAbilityContext): void {
    if (this.busy) return
    const enabled = this.notificationEnabled()
    if (!enabled && this.status.notificationEnabled) this.set({ state: 'denied', notificationEnabled: false })
    else if (enabled !== this.status.notificationEnabled) this.set({ state: this.status.state, notificationEnabled: enabled })
  }
  /** @param context - Ability context bound to the authorization dialog. @returns whether notifications are enabled; false when the query is refused. */
  private notificationEnabled(): boolean {
    try { return notificationManager.isNotificationEnabledSync() }
    catch (error) { this.log('DSH_PUSH_NOTIFICATION_QUERY_FAILED code=' + (error as BusinessError).code); return false }
  }
  /** Explicit user action: authorize system notifications, request the push token and deliver it to the paired desktop. */
  async enable(context: common.UIAbilityContext): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      this.set({ state: 'authorizing', notificationEnabled: this.notificationEnabled() })
      if (!this.status.notificationEnabled) {
        try { await notificationManager.requestEnableNotification(context) }
        catch (error) {
          const code = (error as BusinessError).code
          this.log('DSH_PUSH_NOTIFICATION_AUTH code=' + code)
          this.set({ state: code === 1600004 || code === 1600013 ? 'denied' : 'failed', notificationEnabled: false })
          return
        }
      }
      this.set({ state: 'registering', notificationEnabled: true })
      let token: string
      try { token = await pushService.getToken() }
      catch (error) {
        const state = pushState(error as BusinessError)
        this.log('DSH_PUSH_TOKEN_FAILED state=' + state + ' code=' + (error as BusinessError).code)
        this.set({ state: state, notificationEnabled: true })
        return
      }
      let result: NativePushRegistrationResult
      try { result = token.length > 0 ? await this.register(token) : 'rejected' }
      catch (error) { void error; result = 'rejected' }
      finally { token = '' }
      this.log('DSH_PUSH_TOKEN_DELIVERED desktop=' + result)
      this.set({ state: result === 'registered' ? 'registered' : result === 'desktop-offline' ? 'desktop-offline' : 'failed', notificationEnabled: true })
    } finally { this.busy = false }
  }
  private set(next: NativePushStatus): void { this.status = next; this.publish(next) }
}
