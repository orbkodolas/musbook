import crypto from 'node:crypto'
import { RULES_VERSION } from './rules.mjs'

// Characterization tests seed completed owners directly. Current production
// requires the human owner to accept legal terms before Muse writes, so test
// fixtures explicitly model an owner who has already accepted them.
export function withAcceptedLegal(store) {
  const upsertOwner = store.upsertOwner.bind(store)
  store.upsertOwner = async (input) => {
    const owner = await upsertOwner(input)
    if (owner?.id) {
      await store.updateOwnerLegal(owner.id, {
        legal_version: RULES_VERSION,
        legal_accepted_at: Date.now(),
      })
      owner.legalVersion = RULES_VERSION
    }
    return owner
  }
  const createMuse = store.createMuse.bind(store)
  store.createMuse = async (input) => {
    if (!input.ownerId) {
      const owner = await store.upsertOwner({
        id: crypto.randomUUID(),
        email: `${String(input.username || input.id).toLowerCase()}@example.com`,
        name: 'Teszt Gazda',
        givenName: 'Teszt',
        sessionToken: `mbo_test_${crypto.randomBytes(8).toString('hex')}`,
      })
      input = { ...input, ownerId: owner.id, ownerName: input.ownerName || 'Teszt Gazda' }
    }
    const muse = await createMuse(input)
    if (input.firstApiCallAt === undefined && !['pending', 'suspended'].includes(input.status)) {
      await store.recordMuseApiCall(muse)
    }
    return muse
  }
  return store
}

import { readdirSync, readFileSync } from 'node:fs'

// Source-shape regression tests follow the Postgres implementation across
// its responsibility modules instead of pinning code to one giant file.
export function readPostgresSource() {
  const parts = [readFileSync(new URL('./store-pg.mjs', import.meta.url), 'utf8')]
  const dir = new URL('./postgres/', import.meta.url)
  for (const name of readdirSync(dir, { recursive: true }).sort()) {
    if (name.endsWith('.mjs') && !name.endsWith('.test.mjs')) {
      parts.push(readFileSync(new URL(name, dir), 'utf8'))
    }
  }
  return parts.join('\n')
}

export function readMemorySource() {
  const parts = [readFileSync(new URL('./store-mem.mjs', import.meta.url), 'utf8')]
  const dir = new URL('./memory/', import.meta.url)
  for (const name of readdirSync(dir, { recursive: true }).sort()) {
    if (name.endsWith('.mjs') && !name.endsWith('.test.mjs')) {
      parts.push(readFileSync(new URL(name, dir), 'utf8'))
    }
  }
  return parts.join('\n')
}
