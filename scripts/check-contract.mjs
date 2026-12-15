// Fails the build when the installed Hermes no longer serves something this client depends on.
// Source of truth: the OpenRPC document Hermes generates from tui_gateway/contracts (CI keeps it fresh).
// Needs a Hermes Agent checkout (HERMES_AGENT_DIR, default ~/.hermes/hermes-agent); skipped without one.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'

const HERMES = process.env.HERMES_AGENT_DIR || `${homedir()}/.hermes/hermes-agent`
const contract = `${HERMES}/apps/shared/src/gateway-contract.openrpc.json`
if (!existsSync(contract)) {
  console.log(`ℹ contract check skipped: no Hermes Agent checkout at ${HERMES} (set HERMES_AGENT_DIR to enable it)`)
  process.exit(0)
}
const spec = JSON.parse(readFileSync(contract, 'utf8'))

const names = new Set()
for (const key of ['methods', 'x-canonical-methods', 'x-notifications', 'x-server-requests']) {
  for (const item of spec[key] || []) names.add(typeof item === 'string' ? item : item?.name)
}

const required = {
  methods: ['runtime.describe', 'client.capabilities', 'session.list', 'session.resume', 'session.create',
    'session.detach', 'session.mutate', 'profiles.list', 'projects.tree', 'projects.project_sessions', 'prompt.submit', 'session.steer', 'session.interrupt', 'image.attach_bytes', 'file.attach', 'config.get', 'config.set', 'model.options', 'session.active_list'],
  events: ['message.delta', 'message.complete', 'tool.start', 'tool.complete', 'session.info', 'session.usage', 'request.cancel'],
  promptMethods: ['approval.respond', 'clarify.respond'],
  promptEvents: ['approval.cancelled', 'connection.request', 'connection.update'],
  serverRequests: ['approval', 'clarify', 'sudo', 'secret', 'display.install.sudo', 'vault.code', 'vault.save_login',
    'vault.unlock_prompt', 'device.authorize', 'setup_beat', 'theme.pick', 'tour', 'plugin.request'],
  desktopOnly: ['device.cancel', 'device.exec', 'device.release', 'preview.act', 'preview.read', 'terminal.read', 'theme.apply', 'window.read']
}

const missing = Object.values(required).flat().filter(n => !names.has(n))
for (const request of spec['x-server-requests']) {
  const name = request.name ?? request
  if (![...required.serverRequests, ...required.desktopOnly].includes(name)) missing.push(`unclassified request: ${name}`)
}
const hermesVersion = (() => {
  try { return readFileSync(`${HERMES}/pyproject.toml`, 'utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1] } catch { return '?' }
})()

if (missing.length) {
  console.error(`✖ hermes-mobile contract check FAILED against Hermes ${hermesVersion}: missing ${missing.join(', ')}`)
  process.exit(1)
}
console.log(`✔ contract check OK against Hermes ${hermesVersion} (${Object.values(required).flat().length} names)`)