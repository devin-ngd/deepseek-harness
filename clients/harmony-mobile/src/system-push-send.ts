/** One content-free HarmonyOS notification through the Huawei Push Kit REST API; shared by the standalone probe, the desktop push-smoke command and the automatic notifier. The acknowledgement confirms service acceptance only; transport failures have an unknown outcome. */
export interface SystemPushTarget { readonly projectId: string; readonly bearer: string }

/** Fixed outcome vocabulary; no Huawei response body, request data or token is echoed. */
export type SystemPushOutcome = { readonly kind: 'accepted' } | { readonly kind: 'http'; readonly status: number } | { readonly kind: 'code'; readonly code: string } | { readonly kind: 'unconfirmed' }

/** Notification content; body-free so no Session text ever leaves the desktop. `ttl` seconds bounds offline delivery. */
export interface SystemPushContent { readonly title: string; readonly body: string; readonly ttl: number }
/** `testMessage: true` is the smoke/probe mode; formal delivery omits it so Huawei routes the message as a production notification. */
export interface SystemPushOptions { readonly content?: SystemPushContent; readonly testMessage?: boolean
/** Authenticated Session identifier, not notification text. */
readonly sessionId?: string }

/** Fixed attention copy; identifiers and outcome codes only, never message, question, tool-argument or failure text. */
export const ATTENTION_PUSH_CONTENT = {
  permission: (toolName: string): SystemPushContent => ({ title: 'DSH 需要授权', body: toolName === '' ? '点击返回 DSH 处理。' : `工具 ${toolName} 等待授权，点击返回 DSH。`, ttl: 300 }),
  question: (): SystemPushContent => ({ title: 'DSH 需要回答', body: 'Agent 提了一个问题，点击返回 DSH 回答。', ttl: 300 }),
  /** @param kind - terminal classification; `completed`, `cancelled` and `error` get distinct titles, every other ending reads as ended-without-completion. */
  ended: (kind: AttentionEndKind): SystemPushContent => ({
    title: (() => {
      if (kind === 'completed') return 'DSH 任务已完成'
      if (kind === 'cancelled') return 'DSH 任务已取消'
      if (kind === 'error') return 'DSH 任务出错'
      if (kind === 'interrupted') return 'DSH 任务被中断'
      if (kind === 'blocked') return 'DSH 任务被阻止'
      return kind === 'max-tokens' ? 'DSH 任务达到输出上限' : 'DSH 任务已结束'
    })(),
    body: (() => {
      if (kind === 'completed') return '点击返回 DSH 查看。'
      return kind === 'error' ? '本轮以错误结束，点击返回 DSH 查看详情。' : '本轮未正常完成，点击返回 DSH 查看。'
    })(), ttl: 300,
  }),
} as const
/** Terminal attention kinds the fixed copy distinguishes; mirrors the projection's `AttentionEnd` kinds. */
export type AttentionEndKind = 'completed' | 'cancelled' | 'error' | 'blocked' | 'max-tokens' | 'interrupted' | 'forked'

/** @param value - user-supplied project coordinates. @returns whether both fields match the Push Kit request grammar. */
export function validSystemPushTarget(value: unknown): value is SystemPushTarget {
  if (value === null || typeof value !== 'object') return false
  const { projectId, bearer } = value as Record<string, unknown>
  return typeof projectId === 'string' && /^\d{1,32}$/.test(projectId) && typeof bearer === 'string' && /^[A-Za-z0-9._~-]+$/.test(bearer)
}

/**
 * @param target - Push Kit project id and service-account token, used once and never persisted by this function.
 * @param deviceToken - the paired phone's stored Push Kit token, read by the caller from the device-scoped store.
 * @param send - fetch-compatible transport; tests inject a fixed responder.
 * @param options - fixed content and `testMessage`; the default keeps the historical smoke behaviour (`testMessage: true`, test copy).
 * @returns the fixed outcome; the function throws only for local input errors and never includes request data in them.
 */
export async function sendSystemPush(target: SystemPushTarget, deviceToken: string, send: typeof fetch = fetch, options: SystemPushOptions = {}): Promise<SystemPushOutcome> {
  if (!validSystemPushTarget(target) || typeof deviceToken !== 'string' || !deviceToken.trim() || /\s/.test(deviceToken)) throw new Error('Expected projectId, bearer and a stored device token from the same Push Kit project.')
  const testMessage = options.testMessage ?? true, content = options.content ?? { title: 'DSH 通知测试', body: '点击返回 DSH。', ttl: 300 }
  const sessionId = options.sessionId
  if (sessionId !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(sessionId)) throw new Error('Invalid notification Session identifier.')
  const clickAction = sessionId === undefined ? { actionType: 0 } : { actionType: 1, uri: `dsh-attention://session/${sessionId}` }
  let response: Response
  try {
    response = await send(`https://push-api.cloud.huawei.com/v3/${target.projectId}/messages:send`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { authorization: `Bearer ${target.bearer}`, 'content-type': 'application/json', 'push-type': '0' },
      body: JSON.stringify({
        payload: { notification: { category: 'WORK', title: content.title, body: content.body, clickAction, ...(testMessage ? {} : { foregroundShow: false }) } },
        target: { token: [deviceToken] }, pushOptions: { testMessage, ttl: content.ttl },
      }),
    })
  } catch (error) { void error; return { kind: 'unconfirmed' } }
  if (!response.ok) return { kind: 'http', status: response.status }
  const result = await response.json() as { code?: unknown } | null
  if (typeof result?.code === 'string' && /^\d{8}$/.test(result.code)) {
    return (result.code === '80000000' ? { kind: 'accepted' } : { kind: 'code', code: result.code })
  }
  return { kind: 'unconfirmed' }
}

/** @param outcome - fixed smoke outcome. @returns user-facing sentence without request data. */
export function describeSystemPush(outcome: SystemPushOutcome): string {
  switch (outcome.kind) {
    case 'accepted': return 'Huawei Push Kit accepted the test notification. Verify display and click on the phone.'
    case 'http': return `Huawei Push Kit returned HTTP ${outcome.status}.`
    case 'code': return `Huawei Push Kit acknowledgement: ${outcome.code}.`
    default: return 'Push test outcome unconfirmed. Check local input, connectivity and device before retrying.'
  }
}
