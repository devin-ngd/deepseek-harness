/** Historical lookups for an exact job ID after its live registry record is gone. @module */

import type { Agent } from '@deepseek-ai/dsh-agent'
import { JobError, type JobId } from '@deepseek-ai/dsh-jobs'
import { publicJob, type PublicJobSnapshot } from './render.ts'

/**
 * Return the recorded terminal facts for a missing job in its original Session.
 * The explicit lookup pages the log only on a registry miss and retains no history index.
 * @param agent - caller whose Session can be read.
 * @param id - the requested job.
 * @param signal - cancellation for the history read.
 * @param error - the failure from the live registry.
 * @returns model-visible terminal status without process output.
 */
export async function readMissingJob(
  agent: Agent | undefined, id: JobId, signal: AbortSignal, error: unknown,
): Promise<PublicJobSnapshot> {
  if (!(error instanceof JobError) || error.code !== 'JOB_NOT_FOUND' || agent === undefined) throw error
  let registered = false
  for await (const page of agent.session.readHistoryValues({ signal }, (event) => {
    if (event.type !== 'job/registered' && event.type !== 'job/settled') return undefined
    if (event.data.jobId !== id || event.data.owner !== agent.id) return undefined
    return event.type === 'job/settled' ? event.data : true
  })) {
    for (const record of page) {
      if (record === undefined) continue
      if (record === true) {
        registered = true
        continue
      }
      return publicJob({ ...record, id: record.jobId })
    }
  }
  if (registered) {
    throw new JobError(`job ${id} has a recorded start but no terminal status. Its outcome is unknown. Check the intended effect before rerunning.`, 'JOB_OUTCOME_UNKNOWN')
  }
  throw error
}
