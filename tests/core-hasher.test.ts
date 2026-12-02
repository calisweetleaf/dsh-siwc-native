/**
 * M10 portable Hasher tests (lane8 §5, row M10; §3 line 66).
 *
 * The core wire builder hashes behind `Hasher.sha256Hex`, whose dependency-free
 * pure-TS SHA-256 default must be BYTE-IDENTICAL to node:crypto createHash('sha256')
 * — the prompt_cache_key and the persisted replay key are both on the wire and in
 * session logs. Known NIST vectors pin the algorithm; a node:crypto cross-check and
 * a setHasher injection round-trip pin the equivalence the host relies on.
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { portableHasher, setHasher, sha256Hex } from 'siwc-core/hasher'
import { promptCacheKey, replayKey } from 'siwc-core/core/wire/request'

const nodeHex = (s: string): string => createHash('sha256').update(s).digest('hex')

const VECTORS: [string, string][] = [
  ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
]

describe('portable Hasher (pure-TS SHA-256)', () => {
  it('matches known NIST SHA-256 vectors', () => {
    for (const [input, hex] of VECTORS) expect(portableHasher.sha256Hex(input)).toBe(hex)
  })

  it('is byte-identical to node:crypto across ascii, unicode, long and block-boundary inputs', () => {
    const inputs = [
      '', 'abc', 'session-abc', 'y'.repeat(200),
      'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(63), 'a'.repeat(64), 'a'.repeat(65),
      'héllo 世界 🔑', JSON.stringify(['client-1', 'sub-2', 'gpt-test']),
    ]
    for (const s of inputs) expect(portableHasher.sha256Hex(s)).toBe(nodeHex(s))
  })

  it('setHasher swaps the active digest and sha256Hex routes through it', () => {
    const original = sha256Hex('probe')
    try {
      setHasher({ sha256Hex: nodeHex })
      expect(sha256Hex('probe')).toBe(nodeHex('probe'))
      expect(sha256Hex('probe')).toBe(original)
    } finally {
      setHasher(portableHasher)
    }
    expect(sha256Hex('probe')).toBe(original)
  })

  it('wire keys are byte-identical under the portable default and the node hasher', () => {
    const long = 'z'.repeat(300)
    const portableCache = promptCacheKey(long)
    const portableReplay = replayKey('client-1', 'sub-2', 'gpt-test')
    expect(portableCache).toBe(nodeHex(long))
    expect(portableReplay).toBe(nodeHex(JSON.stringify(['client-1', 'sub-2', 'gpt-test'])).slice(0, 32))
    try {
      setHasher({ sha256Hex: nodeHex })
      expect(promptCacheKey(long)).toBe(portableCache)
      expect(replayKey('client-1', 'sub-2', 'gpt-test')).toBe(portableReplay)
    } finally {
      setHasher(portableHasher)
    }
  })
})
