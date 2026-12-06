import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultConfig } from '../src/config.ts'
import { FileConfigStore } from '../src/storage.ts'
async function directory() {
  const parent = join(process.cwd(), '.fixture')
  await mkdir(parent, { recursive: true })
  return mkdtemp(join(parent, 'storage-'))
}
test('file storage round-trips settings and replaces the previous complete document', async () => {
  const dir = await directory(), path = join(dir, 'config.json')
  const store = new FileConfigStore(path)
  assert.deepEqual((await store.load()).config, defaultConfig())
  const config = defaultConfig(); config.hidden = true; config.revision = 3
  await store.save(config)
  assert.deepEqual((await store.load()).config, config)
  config.colorMode = 'green-up'; config.revision++
  await store.save(config)
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), config)
  assert.deepEqual(await readdir(dir), ['config.json'])
})
test('a malformed settings document is retained with a backup and a visible load warning', async () => {
  const dir = await directory(), path = join(dir, 'config.json')
  await writeFile(path, '{damaged settings')
  const result = await new FileConfigStore(path).load()
  assert.ok(result.error)
  assert.equal(await readFile(path, 'utf8'), '{damaged settings')
  const backup = (await readdir(dir)).find(name => name.startsWith('config.json.invalid-'))
  assert.ok(backup)
  assert.equal(await readFile(join(dir, backup), 'utf8'), '{damaged settings')
})
test('FileConfigStore migrates v1 config to v2 losslessly and creates an idempotent v1-backup', async () => {
  const dir = await directory(), path = join(dir, 'config.json')
  const v1 = {
    version: 1,
    revision: 7,
    instruments: [{ ...defaultConfig().instruments[0], costPrice: 3200, shares: 3 }],
    pinned: [defaultConfig().instruments[0].id],
    alerts: [{ id: 'a1', instrumentId: defaultConfig().instruments[0].id, kind: 'above', value: 3700, enabled: true, cooldownMinutes: 10, once: true }],
    hidden: false,
    colorMode: 'green-up',
    minimalBar: true,
    hideHoldings: true,
    desktopNotify: true,
    showSparklines: true,
    portfolioCurrency: 'USD',
  }
  await writeFile(path, JSON.stringify(v1))
  const store = new FileConfigStore(path)
  const first = await store.load()
  assert.equal(first.error, undefined)
  assert.equal(first.config.version, 2)
  assert.deepEqual(first.config.groups, [])
  assert.equal(first.config.instruments[0].costPrice, 3200)
  assert.equal(first.config.alerts[0].once, true)
  assert.equal(first.config.portfolioCurrency, 'USD')
  assert.equal(first.config.showSparklines, true)

  const backupRaw = await readFile(`${path}.v1-backup`, 'utf8')
  assert.equal(JSON.parse(backupRaw).version, 1)
  const second = await store.load()
  assert.equal(second.config.version, 2)
  assert.equal(await readFile(`${path}.v1-backup`, 'utf8'), backupRaw)
})
