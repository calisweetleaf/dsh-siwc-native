/**
 * Thinking smoother (D-02 / design N-10): the display treatment is verified
 * against a recorded golden stream and controlled cadences — progressive
 * release, the ≤300 ms lag cap, honest waiting/thinking/stalled/thought
 * states, collapse on answer, heading titles without flicker, and lossless
 * text. The smoother is presentation-only: a test asserts the serialized
 * request is identical with the smoother driven and not driven.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ThinkingSmoother } from 'siwc-core/thinking'
import type { ThinkingEvent, ThinkingView } from 'siwc-core/thinking'
import { serializeRequest } from '../src/serialize.ts'

const FRAME = 16

/** Drive one view per frame from `from` to `to`, collecting the views. */
function frames(smoother: ThinkingSmoother, from: number, to: number): ThinkingView[] {
  const views: ThinkingView[] = []
  for (let now = from; now <= to; now += FRAME) views.push(smoother.view(now))
  return views
}

describe('ThinkingSmoother', () => {
  it('stays waiting until the first reasoning byte, even if the answer begins', () => {
    const smoother = new ThinkingSmoother()
    expect(smoother.view(0)).toMatchObject({ state: 'waiting', text: '', pendingChars: 0, collapsed: false })
    smoother.push({ type: 'answer-delta', at: 5 })
    expect(smoother.view(10)).toMatchObject({ state: 'waiting', text: '', collapsed: true })
  })

  it('releases a burst progressively and never lags more than 300 ms', () => {
    const smoother = new ThinkingSmoother()
    const burst = 'x'.repeat(1800)
    smoother.push({ type: 'reasoning-delta', text: burst, at: 0 })
    const views = frames(smoother, FRAME, 300)
    const first = views[0]!
    expect(first.text.length).toBeGreaterThan(0)
    expect(first.text.length).toBeLessThan(burst.length)
    for (let i = 1; i < views.length; i++) {
      // Monotone prefix growth: nothing released is ever taken back or reordered.
      expect(views[i]!.text.startsWith(views[i - 1]!.text)).toBe(true)
    }
    expect(smoother.view(300).text).toBe(burst)
  })

  it('keeps cadence under a continuous stream with the lag cap enforced at every frame', () => {
    const smoother = new ThinkingSmoother()
    const arrivals: { at: number; chars: number }[] = []
    let received = ''
    let released = ''
    for (let now = 0; now <= 2000; now += FRAME) {
      while (arrivals.length === 0 || arrivals[arrivals.length - 1]!.at + 10 <= now) {
        const at = arrivals.length === 0 ? 0 : arrivals[arrivals.length - 1]!.at + 10
        if (at > now) break
        const text = String(arrivals.length % 10).repeat(20)
        smoother.push({ type: 'reasoning-delta', text, at })
        arrivals.push({ at, chars: text.length })
        received += text
      }
      const view = smoother.view(now)
      expect(received.startsWith(view.text)).toBe(true)
      expect(view.text.startsWith(released)).toBe(true)
      released = view.text
      // The oldest unreleased byte must have arrived within the lag cap.
      if (view.pendingChars > 0) {
        let index = view.text.length
        for (const arrival of arrivals) {
          if (index < arrival.chars) {
            expect(now - arrival.at).toBeLessThanOrEqual(300)
            break
          }
          index -= arrival.chars
        }
      }
    }
    smoother.push({ type: 'stream-end', at: 2010 })
    expect(smoother.view(2020).text).toBe(received)
  })

  it('releases at most once per frame: repeating a timestamp releases nothing new', () => {
    const smoother = new ThinkingSmoother()
    smoother.push({ type: 'reasoning-delta', text: 'y'.repeat(900), at: 0 })
    const once = smoother.view(100)
    expect(once.text.length).toBeGreaterThan(0)
    expect(smoother.view(100).text).toBe(once.text)
  })

  it('replays the recorded golden stream losslessly, collapses on the answer, and never touches the request', () => {
    const golden = JSON.parse(readFileSync(join(__dirname, 'golden', 'adapter-reasoning-text-separate-index.json'), 'utf8')) as {
      chunks: { type: string; text?: string; block?: { type: string } }[]
    }
    const options = { model: 'gpt-test', messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'hi' }] }] } as never
    const requestBefore = serializeRequest(options)
    const smoother = new ThinkingSmoother()
    let at = 0
    let reasoningText = ''
    for (const chunk of golden.chunks) {
      at += 20
      if (chunk.type === 'reasoning-delta') {
        smoother.push({ type: 'reasoning-delta', text: chunk.text!, at })
        reasoningText += chunk.text!
      } else if (chunk.type === 'text-delta') smoother.push({ type: 'answer-delta', at })
      else if (chunk.type === 'block-end' && chunk.block?.type === 'reasoning') smoother.push({ type: 'reasoning-end', at })
      else if (chunk.type === 'finish') smoother.push({ type: 'stream-end', at })
    }
    const view = smoother.view(at + FRAME)
    expect(view.text).toBe(reasoningText)
    expect(view.state).toBe('thought')
    expect(view.collapsed).toBe(true)
    expect(view.pendingChars).toBe(0)
    // N-10: the smoother is presentation-only — the wire body is identical.
    expect(serializeRequest(options)).toEqual(requestBefore)
  })

  it('reports honest elapsed while thinking and measured thought time after', () => {
    const smoother = new ThinkingSmoother()
    smoother.push({ type: 'reasoning-delta', text: 'x', at: 1000 })
    expect(smoother.view(3500)).toMatchObject({ state: 'thinking', elapsedMs: 2500 })
    smoother.push({ type: 'reasoning-end', at: 5000 })
    expect(smoother.view(5000)).toMatchObject({ state: 'thought', elapsedMs: 4000 })
  })

  it('says stalled after silence past the bound and recovers on new bytes', () => {
    const smoother = new ThinkingSmoother({ stallAfterMs: 1000 })
    smoother.push({ type: 'reasoning-delta', text: 'x', at: 0 })
    expect(smoother.view(1500).state).toBe('stalled')
    smoother.push({ type: 'reasoning-delta', text: 'y', at: 1600 })
    expect(smoother.view(1600).state).toBe('thinking')
  })

  it('flushes immediately when reasoning ends instead of waiting out the lag budget', () => {
    const smoother = new ThinkingSmoother()
    const burst = 'z'.repeat(500)
    smoother.push({ type: 'reasoning-delta', text: burst, at: 0 })
    smoother.push({ type: 'reasoning-end', at: 50 })
    expect(smoother.view(60)).toMatchObject({ state: 'thought', text: burst, pendingChars: 0 })
  })

  it('turns complete bold lines into step titles', () => {
    const smoother = new ThinkingSmoother()
    const text = '**Planning**\nfoo\n**Coding**\nbar'
    smoother.push({ type: 'reasoning-delta', text, at: 0 })
    smoother.push({ type: 'stream-end', at: 10 })
    const view = smoother.view(20)
    expect(view.text).toBe(text)
    expect(view.steps).toEqual([
      { title: 'Planning', text: 'foo\n' },
      { title: 'Coding', text: 'bar' },
    ])
  })

  it('holds a partial heading briefly instead of flickering it in as body text', () => {
    const smoother = new ThinkingSmoother()
    smoother.push({ type: 'reasoning-delta', text: '**Plan', at: 0 })
    expect(smoother.view(FRAME).text).toBe('')
    smoother.push({ type: 'reasoning-delta', text: 'ning**\nrest', at: 20 })
    const view = smoother.view(300)
    expect(view.steps[0]).toMatchObject({ title: 'Planning' })
    expect(view.text).toBe('**Planning**\nrest')
  })

  it('lets the lag cap override the heading hold so no byte waits past 300 ms', () => {
    const smoother = new ThinkingSmoother()
    smoother.push({ type: 'reasoning-delta', text: '**Plan', at: 0 })
    expect(smoother.view(301).text).toBe('**Plan')
  })

  it('reopens for a second thinking span and accumulates thought time', () => {
    const smoother = new ThinkingSmoother()
    smoother.push({ type: 'reasoning-delta', text: 'a', at: 0 })
    smoother.push({ type: 'reasoning-end', at: 1000 })
    expect(smoother.view(1000)).toMatchObject({ state: 'thought', elapsedMs: 1000 })
    smoother.push({ type: 'reasoning-delta', text: 'b', at: 2000 })
    expect(smoother.view(2100)).toMatchObject({ state: 'thinking', elapsedMs: 1100, collapsed: false })
    smoother.push({ type: 'reasoning-end', at: 2500 })
    expect(smoother.view(2500)).toMatchObject({ state: 'thought', elapsedMs: 1500, text: 'ab' })
  })

  it('never drops or reorders across many segments with newlines and headings', () => {
    const smoother = new ThinkingSmoother()
    let seed = 42
    const next = (bound: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % bound }
    let at = 0
    let received = ''
    let released = ''
    for (let i = 0; i < 200; i++) {
      at += 5 + next(20)
      const piece = i % 17 === 0 ? '**Step ' + i + '**\n' : String(i % 10).repeat(1 + next(40)) + (i % 7 === 0 ? '\n' : '')
      smoother.push({ type: 'reasoning-delta', text: piece, at })
      received += piece
      const view = smoother.view(at)
      expect(received.startsWith(view.text)).toBe(true)
      expect(view.text.startsWith(released)).toBe(true)
      released = view.text
    }
    smoother.push({ type: 'stream-end', at: at + 10 })
    expect(smoother.view(at + 20).text).toBe(received)
  })

  it('finalizes without collapsing when the stream ends before any answer', () => {
    const smoother = new ThinkingSmoother()
    smoother.push({ type: 'reasoning-delta', text: 'only thinking', at: 0 })
    smoother.push({ type: 'stream-end', at: 100 })
    expect(smoother.view(110)).toMatchObject({ state: 'thought', collapsed: false, text: 'only thinking' })
  })
})
