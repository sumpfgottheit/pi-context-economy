import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { page, project, reader, settings, writeMetrics } from '../src/context.mjs'

const config = settings()
const root = mkdtempSync(join(tmpdir(), 'pi-context-economy-'))
after(() => rmSync(root, { recursive: true, force: true }))
const text = 'Line 🐧 Ä\r\n'.repeat(2400)
const call = (name, args, id = 'a') => ({ type: 'toolCall', id, name, arguments: args })
const pair = (name, args, data = text, error = false) => [
  { role: 'assistant', content: [call(name, args)] },
  {
    role: 'toolResult',
    toolName: name,
    toolCallId: 'a',
    isError: error,
    content: [{ type: 'text', text: data }],
  },
]
const view = (messages, options = config) => project(messages, root, options, 'test-session')
const last = (r) => r.output.at(-1).content[0].text

test('Byte limits, UTF-8 and idempotent projection', () => {
  for (const [tool, args, cap, error] of [
    ['bash', { command: 'git -C dir grep pat' }, 4096],
    ['bash', { command: 'cat f' }, 8192],
    ['read', { path: 'file.txt' }, 8192],
    ['codemode', {}, 8192],
    ['grep', {}, 4096],
    ['find', {}, 4096],
    ['ls', {}, 4096],
    ['powershell', {}, 8192],
    ['mcp__test', {}, 8192],
    ['bash', {}, 16384, true],
  ]) {
    for (const n of [cap - 1, cap, cap + 1, cap * 4]) {
      const raw = '🐧'.repeat(Math.floor(n / 4)) + 'x'.repeat(n % 4)
      const input = pair(tool, args, raw, error)
      const r = view(input)
      assert.equal(r.stats.length, Number(n > cap), tool)
      assert.equal(input[1].content[0].text, raw)
      assert.ok(Buffer.byteLength(last(r)) <= cap && !last(r).includes('�'))
      assert.deepEqual(view(r.output).output, r.output)
    }
  }
})

test('Recovery hints and errors are in English', () => {
  const result = view(pair('read', { path: 'example.txt' }))
  assert.match(last(result), /Output truncated from \d+ bytes/)
  assert.match(last(result), /nano_output ref=[a-f0-9]{20} byteOffset=\d+ or read offset=\d+/)
  const [ref] = result.pages.keys()
  assert.match(page(result.pages, ref, 0, 1024), /Continue with nano_output/)
  assert.throws(() => page(result.pages, ref, -1, 1024), /Invalid UTF-8 byte offset/)
  assert.throws(() => page(new Map(), ref, 0, 1024), /no longer available in the current context/)
  assert.throws(() => settings({ readMaxBytes: 1 }), /Invalid setting contextEconomy.readMaxBytes/)
})

test('Bash preserves the start, recap, Pi file hint and exit status', () => {
  const end = 'PLAY RECAP\n[Showing lines 1-5. Full output: /tmp/pi-file]\nCommand exited with code 2'
  const input = pair('bash', { command: 'playbook' }, 'START\n' + text + end, true)
  const r = view(input)
  assert.ok(last(r).startsWith('START') && last(r).endsWith(end))
  assert.equal(r.stats[0].kind, 'error')
  assert.deepEqual(view(input, settings({ preserveErrors: true })).output, input)
  const user = {
    role: 'bashExecution',
    command: 'cat x',
    output: text + 'END',
    exitCode: 0,
    fullOutputPath: '/tmp/saved',
  }
  assert.match(view([user]).output[0].output, /Pi output file: \/tmp\/saved/)
  const longPath = '/tmp/' + 'a/'.repeat(150) + 'saved'
  assert.ok(view([{ ...user, fullOutputPath: longPath }]).output[0].output.includes(longPath))
  assert.equal(view([{ ...user, exitCode: undefined }]).stats[0].kind, 'bash')
  assert.equal(view([{ ...user, cancelled: true, exitCode: null }]).stats[0].kind, 'error')
  const protectNumber = settings({ protectedFiles: ['2'] })
  assert.equal(view(pair('bash', { command: 'cat x 2>&1' }), protectNumber).stats.length, 1)
  assert.equal(view(pair('bash', { command: 'cat 2' }), protectNumber).stats.length, 0)
  assert.equal(view([{ ...user, excludeFromContext: true }]).stats.length, 0)
  assert.ok(
    last(view(pair('grep', {}, text + '[matches limit reached]'))).endsWith('[matches limit reached]'),
  )
})

test('File reads keep whole lines and accurate offsets even with long lines', () => {
  for (const offset of [21, '21']) {
    const r = view(pair('read', { path: 'a', offset }))
    const head = last(r).split('\n[…')[0]
    assert.ok(head.endsWith('\r\n'))
    assert.equal(Number(last(r).match(/byteOffset=(\d+)/)[1]), Buffer.byteLength(head))
    assert.equal(Number(last(r).match(/read offset=(\d+)/)[1]), 21 + head.split('\n').length - 1)
    assert.equal(head + text.slice(head.length), text)
  }
  const r = view(pair('read', { path: 'a', offset: -1 }, 'HTTP 200\n' + 'x'.repeat(20000)))
  assert.ok(last(r).length > 7000)
  assert.doesNotMatch(last(r), /read offset=/)
})

test('Pages cover the visible result without rerunning the command', () => {
  const r = view(pair('bash', { command: 'once' }))
  const ref = last(r).match(/ref=(\w+)/)[1]
  let offset = 0,
    out = ''
  while (offset < Buffer.byteLength(text)) {
    const part = page(r.pages, ref, offset, 1024)
    assert.ok(Buffer.byteLength(part) <= 1024)
    const [chunk, more] = part.split('\n[Continue with')
    out += chunk
    offset = Buffer.byteLength(out)
    if (more) assert.equal(Number(more.match(/byteOffset=(\d+)/)[1]), offset)
    else break
  }
  assert.equal(out, text)
  assert.throws(() => page(r.pages, ref, -1, 1024))
  assert.throws(() => page(r.pages, ref, 7, 1024))
  assert.throws(() => page(new Map(), ref, 0, 1024))
  assert.equal(view(pair(reader, {})).stats.length, 0)
})

test('Instructions, skills, protected directories and search patterns', () => {
  for (const path of [
    'AGENTS.md',
    'docs/AGENTS.override.md',
    'CLAUDE.md',
    'SKILL.md',
    'agent-instructions.md',
    '.pi/prompts/x.md',
    '~/.pi/agent/skills/foo/references/usage.md',
  ]) {
    assert.equal(view(pair('read', { path })).stats.length, 0, path)
  }
  const cfg = settings({ protectedRoots: ['custom'], protectedFiles: ['rules.md'] })
  for (const path of ['custom/abc.txt', 'a/../rules.md'])
    assert.equal(view(pair('read', { path }), cfg).stats.length, 0)
  assert.equal(
    project(pair('read', { path: 'references/usage.md' }), '/project/.agents/skills/foo', cfg).stats
      .length,
    0,
  )
  assert.equal(view(pair('read', { path: 'src/skills/index.ts' })).stats.length, 1)
  assert.equal(view(pair('grep', { glob: '**/SKILL.md' })).stats.length, 0)
  for (const command of [
    'cat<AGENTS.md',
    'cat "x;y" AGENTS.md',
    "cat 'x|y' AGENTS.md",
    'cat "x&y" AGENTS.md',
    'f=AGENTS.md; cat "$f"',
    'cd ~/.pi/agent/skills && cat foo/usage.md',
  ]) {
    assert.equal(view(pair('bash', { command })).stats.length, 0)
  }
  for (const command of [
    'git -C repo grep a',
    '/usr/bin/grep a',
    'egrep a',
    'rg a',
    'fd a',
    'zgrep a',
  ]) {
    assert.equal(view(pair('bash', { command })).stats[0].kind, 'search')
  }
  assert.equal(view(pair('bash', { command: 'echo "see grep docs"; cat x' })).stats[0].kind, 'bash')
  for (const command of [
    'echo "AGENTS.md"; cat big.log',
    'cat big.log # SKILL.md',
    'git log -p -- AGENTS.md',
    'cat big.log | grep AGENTS.md',
    'cat big.log > AGENTS.md',
    'cat big.log; cd skills',
  ]) {
    assert.equal(view(pair('bash', { command })).stats.length, 1, command)
  }
})

test('Explicit path protection, roots and Windows separators', () => {
  for (const path of [
    'C:\\work\\AGENTS.md',
    'C:\\work\\.agents\\skills\\a\\usage.md',
    'C:\\work\\.pi\\prompts\\x.md',
  ]) {
    assert.equal(view(pair('read', { path })).stats.length, 0)
  }
  const manual = settings({
    preserveInstructions: false,
    protectedFiles: ['rules.md'],
    protectedRoots: ['custom'],
  })
  for (const path of ['rules.md', 'custom/a', 'custom']) {
    assert.equal(view(pair('read', { path }), manual).stats.length, 0)
  }
  for (const path of ['AGENTS.md', 'custom-old/a']) {
    assert.equal(view(pair('read', { path }), manual).stats.length, 1)
  }
  assert.equal(
    view(pair('read', { path: '/other/file' }), settings({ protectedRoots: ['/'] })).stats.length,
    0,
  )
  assert.equal(
    view(pair('read', { path: 'C:\\other\\file' }), settings({ protectedRoots: ['C:\\'] })).stats.length,
    0,
  )
})

test('No metrics file is created without a POSIX user ID', () => {
  const getuid = process.getuid
  const dir = mkdtempSync(join(root, 'non-posix-'))
  try {
    process.getuid = undefined
    assert.throws(() => writeMetrics(dir, 'test', config, new Set(), [{ key: 'a' }]), /POSIX/)
    assert.equal(existsSync(join(dir, 'pi-context-economy-metrics.jsonl')), false)
  } finally {
    process.getuid = getuid
  }
})

test('User shell limits apply to output only', () => {
  const command = 'x'.repeat(10000)
  const r = view([{ role: 'bashExecution', command, output: text, exitCode: 0 }])
  assert.equal(r.output[0].command, command)
  assert.equal(r.stats[0].after, Buffer.byteLength(r.output[0].output))
  assert.ok(r.stats[0].after <= config.bashMaxBytes)
})

test('Empty, duplicate, malformed and reused call IDs', () => {
  const [a, b] = pair('read', { path: 'a' })
  const protectedCall = call('read', { path: 'AGENTS.md' })
  const malformed = [{ role: 'assistant', content: null }, b]
  assert.deepEqual(view(malformed).output, malformed)
  for (const content of [null, undefined, 'bad', [null], [{ type: 'text', text: 42 }]]) {
    const invalid = { ...b, content }
    const mixed = view([a, invalid, a, b])
    assert.equal(mixed.output[1], invalid)
    assert.equal(mixed.stats.length, 1)
  }
  const wrongId = [
    { role: 'assistant', content: [call('read', { path: 'a' }, 42)] },
    { ...b, toolCallId: 42 },
  ]
  const mixed = view([...wrongId, a, b])
  assert.equal(mixed.stats.length, 1)
  assert.deepEqual(mixed.output.slice(0, 2), wrongId)
  assert.equal(view([a, { ...b, toolName: 'grep' }]).stats.length, 0)
  for (const id of ['', 'a']) {
    const parallel = [
      { role: 'assistant', content: [{ ...protectedCall, id }, call('read', { path: 'x' }, id)] },
      { ...b, toolCallId: id },
      { ...b, toolCallId: id },
    ]
    assert.deepEqual(view(parallel).output, parallel)
  }
  const r = view([a, b, { role: 'assistant', content: [protectedCall] }, b])
  assert.equal(r.stats.length, 1)
  assert.deepEqual(r.output.slice(0, 2), view([a, b]).output)
  assert.equal(last(view([{ role: 'system', sections: { rules: 'new' } }, a, b])), last(view([a, b])))
  assert.equal(r.output[3], b)
})

test('Text blocks share one budget while images and system messages stay intact', () => {
  const [a, b] = pair('mcp__test', {})
  const image = { type: 'image', data: 'AA==', mimeType: 'image/png' }
  b.content = [{ type: 'text', text: 'a'.repeat(5000) }, image, { type: 'text', text: 'b'.repeat(5000) }]
  const system = { role: 'system', sections: { rules: 'test' } }
  const input = [system, a, system, b]
  const original = structuredClone(input)
  const r = view(input)
  assert.deepEqual(input, original)
  assert.equal(r.output[0], system)
  assert.equal(r.output[2], system)
  assert.equal(r.output[3].content[1], image)
  assert.ok(r.stats[0].after <= 8192)
  assert.equal(
    r.stats[0].after,
    r.output[3].content.reduce((n, c) => n + Buffer.byteLength(c.text ?? ''), 0),
  )
  assert.equal(view(pair('read', { path: 'x' }, 'abc')).stats.length, 0)
})

test('Hooks, model switches, metrics and storage failures', async () => {
  // Mock only Pi imports. Exercise the actual entry point without a model or network.
  const path = join(root, 'pi-context-economy-metrics.jsonl')
  const imports = new Map([
    ['typebox', 'export const Type=new Proxy({}, {get:()=>x=>x})'],
    ['@earendil-works/pi-coding-agent', 'export const getAgentDir=()=>' + JSON.stringify(root)],
  ])
  const hooks = registerHooks({
    resolve(name, ctx, next) {
      if (!imports.has(name)) return next(name, ctx)
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(imports.get(name)) }
    },
  })
  const { default: init } = await import('../src/index.ts').finally(() => hooks.deregister())
  const events = {},
    tools = [],
    notices = []
  let prefs = { models: ['example/small'] },
    session = 'one',
    registered
  init({
    on: (e, fn) => {
      events[e] = fn
    },
    getActiveTools: () => [...tools],
    setActiveTools: (names) => tools.splice(0, tools.length, ...names),
    getSettings: () => ({ contextEconomy: prefs }),
    registerTool: (t) => {
      registered = t
    },
  })
  const ctx = {
    cwd: join(root, 'no-project'),
    model: { provider: 'example', id: 'small' },
    sessionManager: { getSessionId: () => session },
    hasUI: true,
    ui: { notify: (t) => notices.push(t) },
  }
  const input = { messages: pair('bash', { command: 'once' }) }
  const start = () => {
    events.session_start({}, ctx)
    const selectedTools = ['read', 'bash']
    events.before_agent_start({ systemPromptOptions: { selectedTools } }, ctx)
    tools.splice(0, tools.length, ...selectedTools)
  }
  const run = () => events.context_with_system(input, ctx)
  start()
  assert.ok(tools.includes(reader))
  const first = run()
  assert.equal(registered.label, 'Read omitted tool output')
  assert.match(registered.description, /without rerunning the command/)
  assert.ok(notices.includes('Pi Context Economy active (example/small)'))
  assert.deepEqual(run(), first)
  assert.ok(!existsSync(path))
  const ref = first.messages[1].content[0].text.match(/ref=(\w+)/)[1]
  assert.ok(
    (await registered.execute('id', { ref }, null, null, ctx)).content[0].text.startsWith('Line'),
  )
  session = 'two'
  await assert.rejects(registered.execute('id', { ref }, null, null, ctx), /unavailable in the current session/)
  session = 'one'
  events.session_tree()
  await assert.rejects(registered.execute('id', { ref }, null, null, ctx))
  ctx.model.id = 'other'
  events.model_select({}, ctx)
  assert.ok(!tools.includes(reader))
  assert.equal(run(), undefined)
  assert.ok(notices.includes('Pi Context Economy inactive (example/other)'))
  ctx.model.id = 'small'
  events.model_select({}, ctx)
  assert.ok(tools.includes(reader))
  assert.deepEqual(run(), first)
  ctx.model.id = 'other'
  prefs = { models: ['example/other', 'example/next'], metrics: true }
  start()
  assert.notDeepEqual(run(), first)
  run()
  const records = readFileSync(path, 'utf8').trim().split('\n')
  assert.equal(records.length, 1)
  assert.ok(!records[0].includes('Line') && !records[0].includes('once'))
  assert.equal(statSync(path).mode & 0o777, 0o600)
  const record = JSON.parse(records[0])
  assert.equal(record.version, 2)
  assert.equal(record.model, 'example/other')
  assert.equal(record.items[0].limit, 8192)
  for (const id of ['next', 'other']) {
    ctx.model.id = id
    events.model_select({}, ctx)
    run()
  }
  assert.deepEqual(
    readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l).model),
    ['example/other', 'example/next'],
  )
  const skipped = pair('read', { path: 'AGENTS.md' })
  skipped[1].timestamp = 42
  assert.equal(events.context_with_system({ messages: skipped }, ctx), undefined)
  assert.equal(
    JSON.parse(readFileSync(path, 'utf8').trim().split('\n').at(-1)).items[0].skip,
    'protected',
  )
  prefs = { enabled: false }
  start()
  assert.equal(run(), undefined)
  prefs = { models: ['*'], metrics: true }
  start()
  const target = join(root, 'target')
  writeFileSync(target, 'untouched')
  const { renameSync } = await import('node:fs')
  renameSync(path, join(root, 'saved-metrics'))
  symlinkSync(target, path)
  const failed = run()
  assert.match(failed.messages[1].content[0].text, /nano_output/)
  assert.deepEqual(run(), failed)
  assert.equal(readFileSync(target, 'utf8'), 'untouched')
  assert.equal(notices.filter((x) => x.includes('could not save metrics')).length, 1)
  prefs = { readMaxBytes: 1 }
  assert.ok(tools.includes(reader))
  events.session_start({ reason: 'resume' }, ctx)
  assert.ok(notices.some(message => message.includes('Check contextEconomy in settings.json')))
  assert.ok(!tools.includes(reader))
  assert.equal(run(), undefined)
  start()
  assert.equal(run(), undefined)
})
