/**
 * 冲击窗口的起播位置和选粒。
 * 运行：npx esbuild src/audio/grainSelection.test.ts --bundle --platform=node --format=esm --outfile=/tmp/grain-selection-test.mjs && node /tmp/grain-selection-test.mjs
 */
import {
  ATTACK_CLEAR,
  clearAttackSlices,
  grainStartOffset,
  measureAttackScore,
  pickImpactSlice,
} from './grainSelection'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function clickAtStart(sampleRate: number): Float32Array {
  const n = sampleRate
  const out = new Float32Array(n)
  const attack = Math.floor(sampleRate * 0.012)
  for (let i = 0; i < attack; i++) {
    const env = 1 - i / attack
    out[i] = (i % 2 === 0 ? 1 : -1) * env
  }
  return out
}

function steadyTone(sampleRate: number): Float32Array {
  const n = sampleRate
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = Math.sin(2 * Math.PI * 220 * i / sampleRate) * 0.5
  return out
}

function swell(sampleRate: number): Float32Array {
  const n = sampleRate
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const env = i / n
    out[i] = Math.sin(2 * Math.PI * 220 * i / sampleRate) * env
  }
  return out
}

function checkAttackScore() {
  const sampleRate = 44100
  const hit = measureAttackScore(clickAtStart(sampleRate), sampleRate)
  const bed = measureAttackScore(steadyTone(sampleRate), sampleRate)
  const late = measureAttackScore(swell(sampleRate), sampleRate)
  assert(hit >= ATTACK_CLEAR, `hit score ${hit} should clear ${ATTACK_CLEAR}`)
  assert(bed < ATTACK_CLEAR, `steady tone score ${bed} looked like an attack`)
  assert(late < hit, `swell ${late} should be weaker than hit ${hit}`)
}

function checkOffset() {
  assert(grainStartOffset(true, 0.8, 0.08, 0.9) === 0, 'impact grain must start at 0')
  const texture = grainStartOffset(false, 0.8, 0.08, 1)
  assert(Math.abs(texture - 0.36) < 1e-9, `texture offset ${texture}`)
  assert(grainStartOffset(false, 0.05, 0.08, 0.5) === 0, 'short slice has no offset room')
}

function checkSelection() {
  const bed = { id: 'bed', attackScore: 0.05 }
  const hit = { id: 'hit', attackScore: 0.92 }
  const other = { id: 'other', attackScore: 0.08 }
  const pool = [bed, hit, other]
  const picked = pickImpactSlice(pool, () => 0.5)
  assert(picked?.id === 'hit', `expected hit, got ${picked?.id}`)
  const clear = clearAttackSlices(pool)
  assert(clear.length === 1 && clear[0].id === 'hit', 'clear pool should drop the bed')
  assert(pickImpactSlice([], () => 0) === null, 'empty pool')
}

checkAttackScore()
checkOffset()
checkSelection()
console.log('grainSelection tests passed')
