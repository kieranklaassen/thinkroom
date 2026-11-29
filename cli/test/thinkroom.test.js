import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const cli = path.join(repositoryRoot, 'cli', 'bin', 'thinkroom.js')

async function temporaryDirectory(name) {
  return mkdtemp(path.join(tmpdir(), `thinkroom-${name}-`))
}

function runCli(args, { cwd, configHome, input = '', env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: cwd || repositoryRoot,
      env: {
        ...process.env,
        XDG_CONFIG_HOME: configHome || path.join(tmpdir(), 'thinkroom-unused-config'),
        THINKROOM_SKILL_SOURCE: path.join(repositoryRoot, 'cli', 'skill', 'thinkroom'),
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    child.stdin.end(input)
  })
}

async function startServer(handler) {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function jsonRequest(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
}

function sendJson(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(payload))
}

test('help, version, and prime work without a network or login', async () => {
  const root = await temporaryDirectory('prime')
  const configHome = path.join(root, 'config')
  await mkdir(path.join(root, '.git'))
  await mkdir(path.join(root, 'docs', 'solutions', 'architecture'), { recursive: true })
  await mkdir(path.join(root, 'docs', 'plans'), { recursive: true })
  await writeFile(path.join(root, 'AGENTS.md'), '# Instructions\n')
  await writeFile(path.join(root, 'CONCEPTS.md'), '# Concepts\n')
  await writeFile(path.join(root, 'docs', 'solutions', 'architecture', 'durable.md'), '# Durable\n')
  await writeFile(path.join(root, 'docs', 'plans', 'active.md'), '---\nstatus: active\n---\n')

  const version = await runCli(['--version'], { cwd: root, configHome })
  assert.equal(version.code, 0)
  assert.match(version.stdout, /^0\.2\.0/)

  const primed = await runCli(['prime'], { cwd: path.join(root, 'docs'), configHome })
  assert.equal(primed.code, 0, primed.stderr)
  assert.match(primed.stdout, /AGENTS\.md/)
  assert.match(primed.stdout, /CONCEPTS\.md/)
  assert.match(primed.stdout, /docs\/solutions\/architecture\/durable\.md/)
  assert.match(primed.stdout, /docs\/plans\/active\.md/)
  assert.match(primed.stdout, /not connected/)
})

test('init installs the bundled skill into detected agent roots', async () => {
  const root = await temporaryDirectory('skill')
  const configHome = path.join(root, 'config')
  await mkdir(path.join(root, '.git'))
  await mkdir(path.join(root, '.claude'))

  const initialized = await runCli(['init'], { cwd: root, configHome })
  assert.equal(initialized.code, 0, initialized.stderr)
  assert.match(initialized.stdout, /\.claude\/skills\/thinkroom/)

  const installed = await readFile(path.join(root, '.claude', 'skills', 'thinkroom', 'SKILL.md'), 'utf8')
  const source = await readFile(path.join(repositoryRoot, 'cli', 'skill', 'thinkroom', 'SKILL.md'), 'utf8')
  assert.equal(installed, source)
  assert.equal(await readFile(path.join(root, '.claude', 'skills', 'thinkroom', 'agents', 'openai.yaml'), 'utf8'),
    await readFile(path.join(repositoryRoot, 'cli', 'skill', 'thinkroom', 'agents', 'openai.yaml'), 'utf8'))
})

test('login ignores stale credentials, saves a protected token, and links document creation', async (t) => {
  const root = await temporaryDirectory('login')
  const configHome = path.join(root, 'config')
  await mkdir(path.join(configHome, 'thinkroom'), { recursive: true })
  await writeFile(path.join(configHome, 'thinkroom', 'config.json'), JSON.stringify({ token: 'trm_stale' }))
  const seen = { polls: 0 }

  const server = await startServer(async (request, response) => {
    if (request.url === '/api/cli/device_authorizations' && request.method === 'POST') {
      assert.equal(request.headers.authorization, undefined)
      return sendJson(response, 201, {
        device_code: 'device-secret',
        user_code: 'ABCD-EFGH',
        verification_url: `${server.url}/cli/authorize?code=ABCD-EFGH`,
        expires_in: 20,
        interval: 1,
      })
    }
    if (request.url === '/api/cli/device_authorizations/token' && request.method === 'POST') {
      seen.polls += 1
      assert.equal(request.headers.authorization, undefined)
      assert.deepEqual(await jsonRequest(request), { device_code: 'device-secret' })
      return sendJson(response, 200, {
        access_token: 'trm_fresh',
        token_type: 'Bearer',
        account: { id: 7, name: 'Kieran', email: 'kieran@example.com' },
      })
    }
    if (request.url === '/api/cli/session' && request.method === 'GET') {
      assert.equal(request.headers.authorization, 'Bearer trm_fresh')
      return sendJson(response, 200, {
        account: { id: 7, name: 'Kieran', email: 'kieran@example.com' },
        token: { name: 'Thinkroom CLI' },
      })
    }
    if (request.url === '/api/docs' && request.method === 'POST') {
      assert.equal(request.headers.authorization, 'Bearer trm_fresh')
      assert.equal(request.headers['x-agent-name'], 'Codex')
      seen.created = await jsonRequest(request)
      return sendJson(response, 201, { slug: 'abc123', share_url: `${server.url}/d/abc123` })
    }
    return sendJson(response, 404, { error: `Unexpected ${request.method} ${request.url}` })
  })
  t.after(() => server.close())

  const loggedIn = await runCli(['login', '--url', server.url, '--no-open'], { cwd: root, configHome })
  assert.equal(loggedIn.code, 0, loggedIn.stderr)
  assert.match(loggedIn.stdout, /Connected as Kieran/)
  assert.equal(seen.polls, 1)

  const configFile = path.join(configHome, 'thinkroom', 'config.json')
  const stored = JSON.parse(await readFile(configFile, 'utf8'))
  assert.equal(stored.token, 'trm_fresh')
  assert.equal(stored.url, server.url)
  if (process.platform !== 'win32') assert.equal((await stat(configFile)).mode & 0o777, 0o600)

  const identity = await runCli(['whoami'], { cwd: root, configHome })
  assert.equal(identity.code, 0, identity.stderr)
  assert.match(identity.stdout, /Kieran <kieran@example\.com>/)

  const created = await runCli(
    ['new', '-', '--title', 'CLI draft', '--agent', 'Codex'],
    { cwd: root, configHome, input: '# Draft\n' },
  )
  assert.equal(created.code, 0, created.stderr)
  assert.equal(created.stdout.trim(), `${server.url}/d/abc123`)
  assert.deepEqual(seen.created, { title: 'CLI draft', content: '# Draft\n' })
})

test('document commands normalize share URLs and surface API failures', async (t) => {
  const root = await temporaryDirectory('documents')
  const configHome = path.join(root, 'config')
  const seen = []
  const server = await startServer(async (request, response) => {
    const body = ['POST', 'PATCH'].includes(request.method) ? await jsonRequest(request) : null
    seen.push({ method: request.method, url: request.url, body, agent: request.headers['x-agent-name'] })
    if (request.method === 'GET' && request.url === '/api/docs/slug123') {
      return sendJson(response, 200, { slug: 'slug123', content: '# Current' })
    }
    if (request.method === 'PATCH' && request.url === '/api/docs/slug123') {
      return sendJson(response, 409, { error: 'Live state is authoritative.', how_to_revise: 'Propose a suggestion.' })
    }
    if (request.method === 'PATCH' && request.url === '/api/docs/owned123') {
      return sendJson(response, 200, { share_url: `${server.url}/d/owned123` })
    }
    if (request.method === 'POST' && request.url === '/api/docs/slug123/suggestions') {
      return sendJson(response, 201, { suggestion: { id: 12 } })
    }
    if (request.method === 'POST' && request.url === '/api/docs/slug123/comments') {
      return sendJson(response, 201, { comment: { id: 13 } })
    }
    return sendJson(response, 404, { error: 'Unexpected request' })
  })
  t.after(() => server.close())
  const env = { THINKROOM_URL: server.url }

  const shown = await runCli(['show', `${server.url}/d/slug123`], { cwd: root, configHome, env })
  assert.equal(shown.code, 0, shown.stderr)
  assert.equal(shown.stdout.trim(), '# Current')
  assert.equal(shown.stderr, '', 'read-only show must not warn about agent identity')

  const updated = await runCli(['update', 'slug123', '-', '--agent', 'Codex'], {
    cwd: root, configHome, env, input: '# Revision',
  })
  assert.equal(updated.code, 1)
  assert.match(updated.stderr, /Propose a suggestion/)

  const ownerUpdated = await runCli(['update', 'owned123', '-', '--agent', 'Codex'], {
    cwd: root, configHome, env, input: '# Owner revision',
  })
  assert.equal(ownerUpdated.code, 0, ownerUpdated.stderr)
  assert.equal(ownerUpdated.stdout.trim(), `${server.url}/d/owned123`)

  const suggested = await runCli([
    'suggest', `${server.url}/d/slug123`, '--body', 'New', '--replaces', 'Old', '--intent', 'Tighten', '--agent', 'Codex',
  ], { cwd: root, configHome, env })
  assert.equal(suggested.code, 0, suggested.stderr)
  assert.match(suggested.stdout, /Suggestion 12/)

  const commented = await runCli(['comment', 'slug123', '--body', 'Check this', '--anchor', 'Current', '--agent', 'Scout'], {
    cwd: root, configHome, env,
  })
  assert.equal(commented.code, 0, commented.stderr)
  assert.match(commented.stdout, /Comment 13/)

  assert.deepEqual(seen[3].body, { body: 'New', intent: 'Tighten', replaces: 'Old' })
  assert.equal(seen[3].agent, 'Codex')
  assert.deepEqual(seen[4].body, { body: 'Check this', anchor_text: 'Current' })
  assert.equal(seen[4].agent, 'Scout')
})

test('update --replaces/--with sends a targeted replacement without reading a file or stdin', async (t) => {
  const root = await temporaryDirectory('targeted')
  const configHome = path.join(root, 'config')
  const seen = []
  const server = await startServer(async (request, response) => {
    if (request.method === 'PATCH' && request.url === '/api/docs/owned123') {
      seen.push({ body: await jsonRequest(request), agent: request.headers['x-agent-name'] })
      return sendJson(response, 200, {
        share_url: `${server.url}/d/owned123`,
        auto_rejected_suggestions: 1,
      })
    }
    if (request.method === 'PATCH' && request.url === '/api/docs/missing123') {
      await jsonRequest(request)
      return sendJson(response, 422, {
        error: 'The replaces text was not found in the document\u2019s canonical source.',
        next_action: 'GET the state and quote the target verbatim from its content field.',
      })
    }
    return sendJson(response, 404, { error: 'Unexpected request' })
  })
  t.after(() => server.close())
  const env = { THINKROOM_URL: server.url }

  // Piped stdin must be ignored in targeted mode — only the flags are sent.
  const replaced = await runCli(
    ['update', 'owned123', '--replaces', 'Old fact.', '--with', 'New fact.', '--agent', 'Codex'],
    { cwd: root, configHome, env, input: '# Stray piped content that must not be read\n' },
  )
  assert.equal(replaced.code, 0, replaced.stderr)
  assert.equal(replaced.stdout.trim(), `${server.url}/d/owned123`)
  assert.match(replaced.stderr, /auto-rejected 1 pending suggestion\b/,
    'a targeted live replacement keeps the auto-rejected warning contract')
  assert.deepEqual(seen[0].body, { replaces: 'Old fact.', with: 'New fact.' })
  assert.equal(seen[0].agent, 'Codex')

  // Deleting a span: --with "" is valid and must be sent as an empty string.
  const deleted = await runCli(
    ['update', 'owned123', '--replaces', 'Old fact.', '--with', '', '--agent', 'Codex'],
    { cwd: root, configHome, env },
  )
  assert.equal(deleted.code, 0, deleted.stderr)
  assert.deepEqual(seen[1].body, { replaces: 'Old fact.', with: '' })

  // A server 422 (missing/ambiguous target) surfaces the error and hint.
  const missing = await runCli(
    ['update', 'missing123', '--replaces', 'Gone.', '--with', 'x', '--agent', 'Codex'],
    { cwd: root, configHome, env },
  )
  assert.equal(missing.code, 1)
  assert.match(missing.stderr, /was not found/)
  assert.match(missing.stderr, /quote the target verbatim/)
})

test('update refuses half a targeted pair or a targeted pair combined with a file', async (t) => {
  const root = await temporaryDirectory('targeted-validation')
  const configHome = path.join(root, 'config')
  await writeFile(path.join(root, 'revision.md'), '# Full replacement\n')
  const server = await startServer(async (request, response) =>
    sendJson(response, 500, { error: 'The CLI must reject these before any request is sent.' }))
  t.after(() => server.close())
  const env = { THINKROOM_URL: server.url }

  const missingWith = await runCli(
    ['update', 'owned123', '--replaces', 'Old', '--agent', 'Codex'],
    { cwd: root, configHome, env },
  )
  assert.equal(missingWith.code, 1)
  assert.match(missingWith.stderr, /--replaces.*--with/s)

  const missingReplaces = await runCli(
    ['update', 'owned123', '--with', 'New', '--agent', 'Codex'],
    { cwd: root, configHome, env },
  )
  assert.equal(missingReplaces.code, 1)
  assert.match(missingReplaces.stderr, /--replaces.*--with/s)

  const combined = await runCli(
    ['update', 'owned123', 'revision.md', '--replaces', 'Old', '--with', 'New', '--agent', 'Codex'],
    { cwd: root, configHome, env },
  )
  assert.equal(combined.code, 1)
  assert.match(combined.stderr, /not both/)
})

test('update warns in default mode when a live replacement auto-rejected suggestions', async (t) => {
  const root = await temporaryDirectory('auto-rejected')
  const configHome = path.join(root, 'config')
  const server = await startServer(async (request, response) => {
    if (request.method === 'PATCH' && request.url === '/api/docs/replaced123') {
      return sendJson(response, 200, {
        share_url: `${server.url}/d/replaced123`,
        auto_rejected_suggestions: 2,
      })
    }
    if (request.method === 'PATCH' && request.url === '/api/docs/clean123') {
      return sendJson(response, 200, {
        share_url: `${server.url}/d/clean123`,
        auto_rejected_suggestions: 0,
      })
    }
    return sendJson(response, 404, { error: 'Unexpected request' })
  })
  t.after(() => server.close())
  const env = { THINKROOM_URL: server.url }

  const replaced = await runCli(['update', 'replaced123', '-', '--agent', 'Codex'], {
    cwd: root, configHome, env, input: '# Revision',
  })
  assert.equal(replaced.code, 0, replaced.stderr)
  assert.equal(replaced.stdout.trim(), `${server.url}/d/replaced123`)
  assert.match(replaced.stderr, /auto-rejected 2 pending suggestions/)

  const clean = await runCli(['update', 'clean123', '-', '--agent', 'Codex'], {
    cwd: root, configHome, env, input: '# Revision',
  })
  assert.equal(clean.code, 0, clean.stderr)
  assert.equal(clean.stderr, '', 'a replacement with zero auto-rejections must not warn')

  const json = await runCli(['update', 'replaced123', '-', '--agent', 'Codex', '--json'], {
    cwd: root, configHome, env, input: '# Revision',
  })
  assert.equal(json.code, 0, json.stderr)
  assert.equal(json.stderr, '', '--json mode already surfaces the field in stdout, no extra warning needed')
  assert.equal(JSON.parse(json.stdout).auto_rejected_suggestions, 2)
})

test('writes require an agent identity and honor THINKROOM_AGENT', async (t) => {
  const root = await temporaryDirectory('agent-identity')
  const configHome = path.join(root, 'config')
  await mkdir(path.join(configHome, 'thinkroom'), { recursive: true })

  const seen = []
  const server = await startServer(async (request, response) => {
    if (request.url === '/api/docs' && request.method === 'POST') {
      seen.push({ agent: request.headers['x-agent-name'], body: await jsonRequest(request) })
      return sendJson(response, 201, { slug: 'doc1', share_url: `${server.url}/d/doc1` })
    }
    return sendJson(response, 404, { error: `Unexpected ${request.method} ${request.url}` })
  })
  t.after(() => server.close())

  await writeFile(
    path.join(configHome, 'thinkroom', 'config.json'),
    JSON.stringify({ token: 'trm_test', url: server.url }),
  )

  // No --agent and no THINKROOM_AGENT: refuse the write so nothing is misattributed.
  const missing = await runCli(['new', '-', '--title', 'Anon draft'], {
    cwd: root,
    configHome,
    input: '# Draft\n',
    env: { THINKROOM_URL: server.url, THINKROOM_AGENT: '' },
  })
  assert.equal(missing.code, 1)
  assert.match(missing.stderr, /agent identity/)
  assert.match(missing.stderr, /--agent/)
  assert.equal(missing.stdout, '', 'a refused write must not print a share URL')
  assert.equal(seen.length, 0, 'a refused write must never reach the server')

  // THINKROOM_AGENT supplies identity: forward it verbatim and succeed silently.
  const fromEnv = await runCli(['new', '-', '--title', 'Env draft'], {
    cwd: root,
    configHome,
    input: '# Draft\n',
    env: { THINKROOM_URL: server.url, THINKROOM_AGENT: 'Claude' },
  })
  assert.equal(fromEnv.code, 0, fromEnv.stderr)
  assert.equal(fromEnv.stdout.trim(), `${server.url}/d/doc1`)
  assert.equal(seen[0].agent, 'Claude')
  assert.equal(fromEnv.stderr, '', 'an explicit THINKROOM_AGENT must not warn')
})

// Stands in for the program that opens the browser, and records what it is given.
async function recordingOpener(root) {
  const bin = path.join(root, 'bin')
  const log = path.join(root, 'opened')
  await mkdir(bin)
  for (const name of ['open', 'xdg-open']) {
    await writeFile(path.join(bin, name), `#!/bin/sh\nprintf '%s' "$1" > '${log}.tmp' && mv '${log}.tmp' '${log}'\n`, { mode: 0o755 })
  }
  // The opener is detached, so it can finish after the command does.
  const opened = async () => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      try {
        const url = await readFile(log, 'utf8')
        await unlink(log)
        return url
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
    throw new Error('the browser was not opened')
  }
  return { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` }, opened }
}

test('open visits the document on the host that was asked for', { skip: process.platform === 'win32' && 'needs a POSIX opener' }, async () => {
  const root = await temporaryDirectory('open')
  const configHome = path.join(root, 'config')
  await mkdir(path.join(configHome, 'thinkroom'), { recursive: true })
  await writeFile(path.join(configHome, 'thinkroom', 'config.json'), JSON.stringify({ url: 'https://saved.test' }))
  const opener = await recordingOpener(root)
  const saved = { ...opener.env, THINKROOM_URL: '' }
  const named = { ...opener.env, THINKROOM_URL: 'https://env.test/' }

  for (const [args, env, url] of [
    [['slug123'], saved, 'https://saved.test/d/slug123'],
    [['slug123'], named, 'https://env.test/d/slug123'],
    [['slug123', '--url', 'https://flag.test/'], named, 'https://flag.test/d/slug123'],
    [['https://saved.test/d/slug123/edit?x=1'], saved, 'https://saved.test/d/slug123'],
    [['https://saved.test/d/a%20b'], saved, 'https://saved.test/d/a%20b'],
  ]) {
    const result = await runCli(['open', ...args], { cwd: root, configHome, env })
    assert.equal(result.code, 0, result.stderr)
    assert.equal(result.stdout.trim(), url)
    assert.equal(await opener.opened(), url)
  }
})

test('a target that is not a document, or a value that is missing, reaches no server', async (t) => {
  const root = await temporaryDirectory('targets')
  const configHome = path.join(root, 'config')
  const seen = []
  const server = await startServer((request, response) => {
    seen.push(request.url)
    sendJson(response, 200, {})
  })
  t.after(() => server.close())
  const run = (args) => runCli(args, { cwd: root, configHome, env: { THINKROOM_URL: server.url, THINKROOM_AGENT: 'Scout' } })

  for (const [args, message] of [
    [['show'], /slug or share URL is required/],
    [['show', '../cli/session'], /Could not find a Thinkroom document slug/],
    [['update', `${server.url}/notes/1`, '--replaces', 'a', '--with', 'b'], /Could not find a Thinkroom document slug/],
    [['comment', 'slug123', '--body', '--anchor', 'x'], /Missing value for --body/],
    [['comment', 'slug123', '-'], /Comment body is required/],
    [['suggest', 'slug123', '-'], /Suggestion body is required/],
    [['show', 'slug123', '--url', 'file:///etc'], /must use http or https/],
    [['archive', 'slug123'], /Unknown command: archive/],
  ]) {
    const result = await run(args)
    assert.equal(result.code, 1, args.join(' '))
    assert.match(result.stderr, message)
    assert.equal(result.stdout, '')
  }
  assert.deepEqual(seen, [])
})
