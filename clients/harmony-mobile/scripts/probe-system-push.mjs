/** Standalone smoke: send one content-free HarmonyOS notification to the selected test device from a private JSON config on stdin. The request logic is shared with the desktop push-smoke command. */
import { pathToFileURL } from 'node:url'

/** @returns the shared sender; loaded through tsx so the standalone script and the desktop command cannot drift apart. */
async function shared() {
  const { describeSystemPush, sendSystemPush } = await import('./../src/system-push-send.ts')
  return { describeSystemPush, sendSystemPush }
}

/** The Huawei acknowledgement confirms service acceptance only. Transport failures have an unknown outcome. */
export async function sendProbe(config, send = fetch) {
  const { describeSystemPush, sendSystemPush } = await shared()
  return describeSystemPush(await sendSystemPush(config, config.deviceToken, send))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.stdin.isTTY || process.argv.length !== 2) throw new Error('Supply private JSON on stdin.')
    let input = ''
    for await (const chunk of process.stdin.setEncoding('utf8')) {
      input += chunk
      if (input.length > 32768) throw new Error('Input too large.')
    }
    console.log(await sendProbe(JSON.parse(input)))
  } catch (error) {
    // JSON parser and HTTP client exceptions may contain request data; print only our own fixed diagnostics.
    const message = error instanceof Error ? error.message : ''
    console.error(/^(?:Huawei Push Kit returned HTTP \d{3}\.|Huawei Push Kit acknowledgement: (?:\d{8}|unrecognized response)\.|Expected projectId, bearer and a stored device token from the same Push Kit project\.|Supply private JSON on stdin\.|Input too large\.|Push test outcome unconfirmed\. Check local input, connectivity and device before retrying\.)$/.test(message) ? message : 'Push test outcome unconfirmed. Check local input, connectivity and device before retrying.')
    process.exitCode = 1
  }
}
