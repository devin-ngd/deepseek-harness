/** Offline native entry; no credentials, IPC, desktop transport or device permissions. The product UI is dark-only. */
import { ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { pushService, pushCommon } from '@kit.PushKit'
import { NativeLifecycle } from '../native/NativeLifecycle'

const PAGE_BACKGROUND: string = '#0D0F13'
const SYSTEM_BAR_CONTENT: string = '#E8EAF0'
const FOREGROUND_RETRY_LIMIT: number = 5
const FOREGROUND_RETRY_BASE_MS: number = 1000
const FOREGROUND_RETRY_MAX_MS: number = 8000
interface AttentionPayload { notification?: AttentionTitle }
interface AttentionTitle { title?: string }

export default class EntryAbility extends UIAbility {
  private foregroundRetries: number = 0
  private receiveNotification(want: Want): void {
    const match = /^dsh-attention:\/\/session\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})$/.exec(want.uri ?? '')
    if (match !== null) AppStorage.setOrCreate<string>('notificationSession', match[1])
  }
  onCreate(want: Want): void { this.receiveNotification(want) }
  onNewWant(want: Want): void { this.receiveNotification(want) }
  onBackground(): void { AppStorage.setOrCreate<boolean>('productInForeground', false); void NativeLifecycle.background().catch((error: Error) => { void error; console.error('DSH_NATIVE_BACKGROUND_FAILED') }) }
  onForeground(): void { AppStorage.setOrCreate<boolean>('productInForeground', true); this.foregroundRetries = 0; this.restoreNative() }
  /** The system reports the foreground while the user keys may still be locked; a failed restore is retried with a growing delay while the page stays visible. */
  private restoreNative(): void {
    void NativeLifecycle.foreground().then(() => { this.foregroundRetries = 0 }, (error: Error) => {
      void error; console.error('DSH_NATIVE_FOREGROUND_FAILED')
      if (this.foregroundRetries >= FOREGROUND_RETRY_LIMIT) return
      const delay = Math.min(FOREGROUND_RETRY_MAX_MS, FOREGROUND_RETRY_BASE_MS * Math.pow(2, this.foregroundRetries)); this.foregroundRetries++
      setTimeout(() => { if (AppStorage.get<boolean>('productInForeground') === true) this.restoreNative() }, delay)
    })
  }
  async onDestroy(): Promise<void> { await NativeLifecycle.destroy() }
  onWindowStageCreate(stage: window.WindowStage): void {
    // Colour mode and system-bar colours are cosmetic; a refusal must not block the page.
    try {
      this.context.getApplicationContext().setColorMode(ConfigurationConstant.ColorMode.COLOR_MODE_DARK)
    } catch (error) {
      console.warn('Dark colour mode refused: ' + (error as Error).message)
    }
    let main: window.Window | undefined = undefined
    try {
      main = stage.getMainWindowSync()
    } catch (error) {
      console.warn('Main window unavailable for colouring: ' + (error as Error).message)
    }
    try {
      pushService.receiveMessage('DEFAULT', this, (payload: pushCommon.PushPayload): void => {
        if (payload.type !== 'ALERT' || !AppStorage.get<boolean>('productInForeground')) return
        try {
          const notice = JSON.parse(payload.data) as AttentionPayload
          const title = notice.notification?.title
          if (typeof title === 'string' && title.length > 0) main?.getUIContext().getPromptAction().showToast({ message: title })
        } catch (error) { console.warn('DSH_FOREGROUND_NOTICE_UNAVAILABLE') }
      })
    } catch (error) { console.warn('DSH_FOREGROUND_NOTICE_REGISTRATION_FAILED') }
    main?.setWindowSystemBarProperties({ statusBarColor: PAGE_BACKGROUND, statusBarContentColor: SYSTEM_BAR_CONTENT, navigationBarColor: PAGE_BACKGROUND, navigationBarContentColor: SYSTEM_BAR_CONTENT }).catch((error: Error) => { console.warn('System bar colour refused: ' + error.message) })
    stage.loadContent('pages/Index', (error) => {
      if (error.code !== 0) { console.error('Offline lab page failed to load: ' + error.code); return }
      // The gesture-bar strip below the page shows the window background, not navigationBarColor.
      try {
        main?.setWindowBackgroundColor(PAGE_BACKGROUND)
      } catch (backgroundError) {
        console.warn('Window background colour refused: ' + (backgroundError as Error).message)
      }
    })
  }
}
