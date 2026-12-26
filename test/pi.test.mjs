import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const model = {
  id: 'small',
  provider: 'example',
  name: 'Probe',
  api: 'openai-completions',
  baseUrl: 'http://127.0.0.1:1',
  reasoning: true,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  maxTokens: 65536,
  contextWindow: 262144,
}

test('Pi loads the package and pages through output without rerunning the command', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pi-context-economy-sdk-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'project')
  const agentDir = join(root, 'agent')
  mkdirSync(cwd)
  mkdirSync(agentDir)
  // Node's test runner isolates this file in a child process.
  process.env.PI_CODING_AGENT_DIR = agentDir
  process.env.PI_OFFLINE = '1'
  globalThis.fetch = () => {
    throw new Error('Unexpected network access in the offline test')
  }

  const { createAgentSession, SessionManager } = await import('@earendil-works/pi-coding-agent')
  const packageDir = fileURLToPath(new URL('../', import.meta.url))
  const messages = [
    { role: 'system', sections: { rules: 'Keep this message' }, content: '', timestamp: 0 },
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'a', name: 'bash', arguments: { command: 'probe' } }],
    },
    {
      role: 'toolResult',
      toolCallId: 'a',
      toolName: 'bash',
      isError: false,
      content: [{ type: 'text', text: 'a'.repeat(12000) + 'PLAY RECAP' }],
    },
  ]

  for (const [contextEconomy, options, enabled] of [
    [{}, {}, true],
    [{ enabled: false }, {}, false],
    [{ models: ['example/other'] }, {}, false],
    [{}, { excludeTools: ['nano_output'] }, false],
    [{}, { noTools: 'all' }, false],
  ]) {
    writeFileSync(
      join(agentDir, 'settings.json'),
      JSON.stringify({ packages: [packageDir], contextEconomy }),
    )
    const { session, extensionsResult } = await createAgentSession({
      model,
      cwd,
      agentDir,
      sessionManager: SessionManager.inMemory(cwd),
      ...options,
    })
    try {
      assert.deepEqual(extensionsResult.errors, [])
      const errors = []
      await session.bindExtensions({ onError: (e) => errors.push(e) })
      // Exercise the Pi 1.12 loadout lifecycle, stopping before any provider request.
      await session._prepareRun({ messageType: 'user', prompt: 'Probe' })
      assert.equal(session.getActiveToolNames().includes('nano_output'), enabled)
      const out = await session.agent.transformContext(messages)
      assert.deepEqual(out[0], messages[0])
      if (enabled) {
        const preview = out.at(-1).content[0].text
        assert.ok(preview.endsWith('PLAY RECAP') && Buffer.byteLength(preview) <= 8192)
        const [, ref, start] = preview.match(/ref=(\w+) byteOffset=(\d+)/)
        const tool = session.agent.state.tools.find((t) => t.name === 'nano_output')
        const result = await tool.execute('test', { ref, byteOffset: Number(start) })
        assert.equal(result.content[0].text, messages[2].content[0].text.slice(Number(start)))
      } else {
        assert.deepEqual(out, messages)
      }
      assert.equal(errors.length, 0)
      assert.equal(existsSync(join(cwd, '.pi')), false)
      assert.equal(existsSync(join(agentDir, 'pi-context-economy-metrics.jsonl')), false)
    } finally {
      await session.dispose()
    }
  }
})
