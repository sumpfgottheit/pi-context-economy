// Only project a smaller view for the provider. Never edit Pi's transcript.
import { createHmac, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const version = 2
export const reader = 'nano_output'
const defaults = {
  enabled: true,
  metrics: false,
  preserveErrors: false,
  preserveInstructions: true,
  models: ['*'],
  searchMaxBytes: 4096,
  bashMaxBytes: 8192,
  readMaxBytes: 8192,
  errorMaxBytes: 16384,
  otherMaxBytes: 8192,
  protectedFiles: [],
  protectedRoots: [],
}

export function settings(input = {}) {
  const config = { ...defaults }
  for (const [k, v] of Object.entries(input)) {
    const d = defaults[k]
    const valid = Array.isArray(d)
      ? Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim())
      : typeof d === 'boolean'
        ? typeof v === 'boolean'
        : typeof d === 'number' && Number.isSafeInteger(v) && v >= 1024
    if (!valid) throw new Error('Invalid setting contextEconomy.' + k)
    config[k] = v
  }
  return config
}

function absolute(path, cwd) {
  return path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(cwd, path)
}

const instruction =
  /(?:^|\/)(?:AGENTS(?:\.override)?|SKILL|CLAUDE|agent-instructions|(?:APPEND_)?SYSTEM)\.md$/i
const skill =
  /(?:^|\/)(?:\.pi\/(?:agent\/)?prompts|(?:\.agents|\.claude|\.pi(?:\/agent)?)\/skills)(?:\/|$)/i
const shell = new Set(['bash', 'powershell'])
const searches = new Set(['grep', 'find', 'ls'])
// Recognize direct inputs to common file readers, not every word in the shell.
// No evaluation, expansion or filesystem access. Complex scripts remain opaque.
function shellInputs(command, cwd) {
  const paths = []
  const variables = new Map()
  let dir = cwd
  const parts = command.match(/(?:"[^"]*"|'[^']*'|[^"';|&\n])+/g) ?? []
  for (const part of parts) {
    const words = part.match(/"[^"]*"|'[^']*'|\d*(?:>>?|<)|[^\s<>"']+/g) ?? []
    const args = []
    for (let i = 0; i < words.length; i++) {
      const word = words[i]
      if (word.startsWith('#')) break
      if (/^\d*>/.test(word)) {
        i++
        continue
      }
      if (/^\d*<$/.test(word)) continue
      const value = word.replace(/^["']|["']$/g, '')
      const assign = value.match(/^([A-Za-z_]\w*)=(.*)$/)
      if (assign && !args.length) {
        variables.set('$' + assign[1], assign[2])
        continue
      }
      args.push(variables.get(value) ?? value)
    }
    const program = args.shift()?.split('/').pop()
    if (program === 'cd' && args[0]) dir = absolute(args[0], dir)
    if (!/^(?:cat|bat|head|tail|less|more|nl|Get-Content|type)$/i.test(program ?? '')) continue
    for (const p of args) if (p && !p.startsWith('-')) paths.push(absolute(p, dir))
  }
  return paths
}

function protectedInput(tool, input, cwd, config) {
  const normalize = (p) => absolute(p, cwd).replaceAll('\\', '/')
  const paths = [input.path, input.glob, input.file_path].filter((x) => typeof x === 'string')
  if (shell.has(tool) && typeof input.command === 'string') {
    for (const path of shellInputs(input.command, cwd)) paths.push(path)
  }
  const roots = config.protectedRoots.map(normalize)
  const files = config.protectedFiles.map(normalize)
  return paths.some((p) => {
    if (!p) return false
    const path = normalize(p)
    if (
      files.includes(path) ||
      roots.some((root) => path === root || path.startsWith(root.endsWith('/') ? root : root + '/'))
    )
      return true
    return (
      config.preserveInstructions &&
      (instruction.test(path) || skill.test(path) || /\/skills\/.*\.md$/i.test(path))
    )
  })
}

function isSearch(tool, command) {
  if (searches.has(tool)) return true
  if (!shell.has(tool) || typeof command !== 'string') return false
  const unquoted = command.replace(/"[^"]*"|'[^']*'/g, 'arg')
  return unquoted
    .split(/[;&|\n]/)
    .some((part) =>
      /^\s*(?:\S*\/)?(?:rg|[ezf]?grep|ag|fd|find|git(?:\s+-C\s+\S+)*\s+grep)(?:\s|$)/.test(part),
    )
}

// Work in UTF-8 bytes, taking a whole line when that leaves at least half the budget.
function boundary(buf, end) {
  while (end > 0 && (buf[end] & 192) === 128) end--
  return end
}

function crop(raw, limit, readOffset, error, ref, path) {
  const buf = Buffer.from(raw)
  const file =
    path && Buffer.byteLength(path) <= limit / 3 && !buf.subarray(-Math.floor(limit / 5)).includes(path)
      ? '\nPi output file: ' + path
      : ''
  const prefix = '\n[… Output truncated from ' + buf.length + ' bytes. Read more without rerunning the command: ' + reader + ' ref=' + ref
  const budget = limit - Buffer.byteLength(prefix + file) - 110
  const headBudget = readOffset ? budget : Math.floor(budget * (error ? 0.3 : 0.6))
  const newline = buf.lastIndexOf(10, headBudget - 1) + 1
  const cut = newline >= headBudget / 2 ? newline : boundary(buf, headBudget)
  const head = buf.toString('utf8', 0, cut)
  let hint = ''
  if (readOffset && cut === newline) {
    hint = ' or read offset=' + (readOffset + head.split('\n').length - 1)
  }
  let tail = buf.length
  if (!readOffset) {
    tail -= budget - cut
    while ((buf[tail] & 192) === 128) tail++
  }
  const marker = prefix + ' byteOffset=' + cut + hint + file + ' …]\n'
  return { head: head.length, tail: raw.length - buf.toString('utf8', tail).length, marker }
}

// Keep text fragments on the correct side of images and preserve block metadata.
function spliceBlocks(content, { head, tail, marker }) {
  let pos = 0
  return content.flatMap((block) => {
    if (block.type !== 'text') return [block]
    const start = pos
    pos += block.text.length
    const text =
      block.text.slice(0, Math.max(0, head - start)) +
      (start < head && head <= pos ? marker : '') +
      block.text.slice(Math.max(0, tail - start))
    return text ? [{ ...block, text }] : []
  })
}

function callsIn(message) {
  const calls = new Map()
  if (!Array.isArray(message.content)) return calls
  for (const part of message.content) {
    if (part?.type !== 'toolCall' || typeof part.id !== 'string' || !part.id.trim()) continue
    calls.set(part.id, calls.has(part.id) ? undefined : part)
  }
  return calls
}

export function project(messages, cwd, config, salt = randomBytes(32)) {
  let calls = new Map()
  const pages = new Map()
  const stats = []
  const output = messages.map((m) => {
    if (m.role === 'assistant') calls = callsIn(m)
    const bash = m.role === 'bashExecution'
    if (bash ? m.excludeFromContext : m.role !== 'toolResult' || m.toolName === reader) return m
    const tool = bash ? 'bash' : m.toolName
    const call = bash ? { name: tool, arguments: { command: m.command } } : calls.get(m.toolCallId)
    if (!bash) calls.delete(m.toolCallId)
    if (
      bash
        ? typeof m.output !== 'string'
        : !Array.isArray(m.content) ||
          m.content.some((block) => !block || (block.type === 'text' && typeof block.text !== 'string'))
    )
      return m
    const input = call?.arguments ?? {}
    const error = bash ? m.cancelled || (m.exitCode != null && m.exitCode !== 0) : m.isError
    const kind = error
      ? 'error'
      : isSearch(tool, input.command)
        ? 'search'
        : shell.has(tool)
          ? 'bash'
          : tool === 'read'
            ? 'read'
            : 'other'
    const limit = config[kind + 'MaxBytes']
    const raw = bash
      ? m.output
      : m.content
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('')
    if (!raw) return m
    const before = Buffer.byteLength(raw)
    if (before <= limit) return m
    const key = [m.timestamp, m.toolCallId, tool].join('/')
    const skip =
      !call?.arguments || call.name !== tool
        ? 'unmatched'
        : error && config.preserveErrors
          ? 'error'
          : protectedInput(tool, input, cwd, config)
            ? 'protected'
            : undefined
    if (skip) {
      if (config.metrics) stats.push({ key, kind, before, after: before, skip })
      return m
    }
    // Stable across requests in this session, without a public content hash.
    const ref = createHmac('sha256', salt)
      .update(key)
      .update('\0')
      .update(raw)
      .digest('hex')
      .slice(0, 20)
    pages.set(ref, raw)
    const offset = Number(input.offset ?? 1)
    const readOffset = kind === 'read' && Number.isSafeInteger(offset) && offset > 0 ? offset : 0
    // Never send opaque details of third-party tools to the model.
    const path = bash ? m.fullOutputPath : shell.has(tool) ? m.details?.fullOutputPath : undefined
    const range = crop(raw, limit, readOffset, error, ref, typeof path === 'string' ? path : '')
    const after =
      before - Buffer.byteLength(raw.slice(range.head, range.tail)) + Buffer.byteLength(range.marker)
    stats.push({ key: ref, kind, before, after })
    if (!bash) return { ...m, content: spliceBlocks(m.content, range) }
    return { ...m, output: raw.slice(0, range.head) + range.marker + raw.slice(range.tail) }
  })
  return { output, pages, stats }
}

export function page(pages, ref, offset, limit) {
  const text = pages.get(ref)
  if (text === undefined) throw new Error('This output is no longer available in the current context.')
  const buf = Buffer.from(text)
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= buf.length ||
    boundary(buf, offset) !== offset
  )
    throw new Error('Invalid UTF-8 byte offset.')
  const end = boundary(buf, Math.min(buf.length, offset + limit - 110))
  const next =
    end === buf.length ? '' : '\n[Continue with ' + reader + ' ref=' + ref + ' byteOffset=' + end + ']'
  return buf.toString('utf8', offset, end) + next
}

export function writeMetrics(agentDir, model, config, seen, stats) {
  const metricKey = (s) => model + '\0' + s.key
  const fresh = stats.filter((s) => !seen.has(metricKey(s)))
  if (!fresh.length) return
  const { O_CREAT, O_APPEND, O_WRONLY, O_NOFOLLOW, O_NONBLOCK } = constants
  if (typeof process.getuid !== 'function' || !O_NOFOLLOW || !O_NONBLOCK) {
    throw new Error('Metrics require POSIX file protection.')
  }
  const fd = openSync(
    join(agentDir, 'pi-context-economy-metrics.jsonl'),
    O_CREAT | O_APPEND | O_WRONLY | O_NOFOLLOW | O_NONBLOCK,
    0o600,
  )
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || st.nlink !== 1 || st.mode & 0o077 || st.uid !== process.getuid()) {
      throw new Error('Refusing to write to an unsafe metrics file.')
    }
    const items = fresh.map(({ kind, before, after, skip }) => ({
      kind,
      skip,
      limit: config[kind + 'MaxBytes'],
      before,
      after,
    }))
    writeFileSync(fd, JSON.stringify({ time: Date.now(), version, model, items }) + '\n')
    for (const s of fresh) seen.add(metricKey(s))
  } finally {
    closeSync(fd)
  }
}
