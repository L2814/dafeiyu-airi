import { describe, expect, it } from 'vitest'

import { installStrictToolSchemaMatchers } from '../testing/strict-tool-schema'
import { qqBridgeTools } from './qq-bridge'

installStrictToolSchemaMatchers()

describe('qq bridge tools', () => {
  it('keeps the desktop chat QQ tools compatible with strict providers', async () => {
    const desktopChatToolNames = new Set(['qq_list_conversations', 'qq_get_recent_messages', 'qq_send_message', 'qq_speak'])
    const tools = (await qqBridgeTools()).filter(({ function: { name } }) => desktopChatToolNames.has(name))

    expect(tools.map(({ function: { name } }) => name)).toEqual([...desktopChatToolNames])
    expect(tools).toSatisfyStrictToolSchemas()
  })
})
