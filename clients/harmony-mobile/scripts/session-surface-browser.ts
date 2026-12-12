/** Browser-only imports for the upstream windowed surface reader. The Host entry also loads Node header validation. */
export { SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session/types'
export { MESSAGE_PROJECTION_EVENT_TYPES } from '../../../packages/core/session/src/known-event-types.ts'
export { assertSourceEventReferences, deriveEventMessage, validateSessionEventData,
  validateSurfaceMetadata } from '../../../packages/core/session/src/surface.ts'
