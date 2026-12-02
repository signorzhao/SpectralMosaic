/**
 * 用合成信号核对实时分析路径，规则对齐 core/src/stn.rs。
 * 运行：npx esbuild src/audio/referenceAnalysis.test.ts --bundle --platform=node --format=esm --outfile=/tmp/stn-test.mjs && node /tmp/stn-test.mjs
 */
import { FREQUENCY_BANDS } from '../types'
import {
  ANALYSIS_FFT_SIZE,
  ANALYSIS_HOP_SIZE,
  analyzeReferencePcm,
  applyReferenceEvents,
  detectPitchCurve,
  segmentReferenceEvents,
} from './referenceAnalysis'
import type { ReferenceAnalysis, ReferenceEvent } from '../types'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function sum(values: ArrayLike<number>): number {
  let total = 0
  for (let i = 0; i < values.length; i++) total += values[i]
  return total
}

function kindDuration(events: ReferenceEvent[], kind: ReferenceEvent['kind']): number {
  return events.filter(event => event.kind === kind).reduce((total, event) => total + (event.end - event.start), 0)
}

function sine(freq: number, seconds: number, sampleRate: number, amp: number): Float32Array {
  const n = Math.floor(seconds * sampleRate)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = Math.sin(2 * Math.PI * freq * i / sampleRate) * amp
  return out
}

function noise(seconds: number, sampleRate: number, amp: number): Float32Array {
  const n = Math.floor(seconds * sampleRate)
  const out = new Float32Array(n)
  let state = 0x12345678
  for (let i = 0; i < n; i++) {
    state = Math.imul(state, 1664525) + 1013904223
    const unit = ((state >>> 8) & 0xffffff) / 0x1000000
    out[i] = (unit * 2 - 1) * amp
  }
  return out
}

function impulses(seconds: number, sampleRate: number, period: number): Float32Array {
  const n = Math.floor(seconds * sampleRate)
  const out = new Float32Array(n)
  let at = ANALYSIS_HOP_SIZE + (ANALYSIS_FFT_SIZE >> 1)
  const step = Math.floor(period * sampleRate)
  while (at < n) {
    for (let k = 0; k < 4 && at + k < n; k++) out[at + k] = 1
    at += Math.max(1, step)
  }
  return out
}

function checkBandsAndSine() {
  const sampleRate = 44100
  const low = analyzeReferencePcm(sine(100, 1, sampleRate, 0.6), sampleRate)
  const mid = analyzeReferencePcm(sine(1000, 1, sampleRate, 0.6), sampleRate)
  const high = analyzeReferencePcm(sine(6000, 1, sampleRate, 0.6), sampleRate)
  assert(FREQUENCY_BANDS.LOW_CUTOFF === 250 && FREQUENCY_BANDS.HIGH_CUTOFF === 4000, 'cutoffs drifted')
  assert(sum(low.lowEnergy) > sum(low.midEnergy) * 2, '100Hz should be low')
  assert(sum(mid.midEnergy) > sum(mid.lowEnergy) * 2, '1kHz should be mid')
  assert(sum(mid.midEnergy) > sum(mid.highEnergy) * 2, '1kHz should not be high')
  assert(sum(high.highEnergy) > sum(high.midEnergy), '6kHz should be high')

  const tonal = sum(mid.tonalEnergy)
  const transient = sum(mid.transientEnergy)
  const noiseEnergy = sum(mid.noiseEnergy)
  assert(tonal > transient * 2 && tonal > noiseEnergy * 2, `sine STN tonal=${tonal} transient=${transient} noise=${noiseEnergy}`)
  const events = segmentReferenceEvents({ ...mid, sampleRate, pitchCurve: undefined, pitchConfidence: undefined })
  assert(kindDuration(events, 'tonalTexture') > 0.6, 'sine should be a tonal texture')
  for (let i = 0; i < mid.frameFlux.length; i++) {
    assert(mid.frameFlux[i] >= 0 && mid.frameFlux[i] <= 1, 'flux out of range')
  }
}

function checkImpulses() {
  const analysis = analyzeReferencePcm(impulses(1, 44100, 0.25), 44100)
  assert(sum(analysis.transientEnergy) > sum(analysis.tonalEnergy), 'impulses should be transient')
  const events = segmentReferenceEvents({ ...analysis, sampleRate: 44100 })
  const impacts = events.filter(event => event.kind === 'impact')
  assert(impacts.length >= 2, `expected impacts, got ${events.map(event => event.kind).join(',')}`)
}

function checkNoise() {
  const analysis = analyzeReferencePcm(noise(1, 44100, 0.4), 44100)
  assert(sum(analysis.noiseEnergy) > sum(analysis.tonalEnergy), 'noise energy')
  assert(sum(analysis.noiseEnergy) > sum(analysis.transientEnergy), 'noise vs transient')
  const events = segmentReferenceEvents({ ...analysis, sampleRate: 44100 })
  assert(kindDuration(events, 'noiseTexture') > 0.4, 'noise should form a texture')
}

function checkSilence() {
  const analysis = analyzeReferencePcm(new Float32Array(44100), 44100)
  const events = segmentReferenceEvents({ ...analysis, sampleRate: 44100 })
  assert(events.length === 0, 'silence has events')
  assert(sum(analysis.lowEnergy) < 1e-6, 'silence has band energy')
}

function checkCrafted() {
  const n = 80
  const transientEnergy = new Float32Array(n)
  const tonalEnergy = new Float32Array(n)
  const noiseEnergy = new Float32Array(n)
  const frameFlux = new Float32Array(n).fill(0.05)
  const pitchCurve = new Float32Array(n)
  for (let i = 0; i < 6; i++) transientEnergy[i] = 1
  for (let i = 12; i < 40; i++) {
    tonalEnergy[i] = 1
    pitchCurve[i] = 440
  }
  for (let i = 40; i < 80; i++) noiseEnergy[i] = 1
  const events = segmentReferenceEvents({
    transientEnergy, tonalEnergy, noiseEnergy, frameFlux, pitchCurve,
    sampleRate: 44100, hopSize: 512, frameCount: n,
  })
  assert(events.some(event => event.kind === 'impact'), 'missing impact')
  assert(events.some(event => event.kind === 'tonalTexture'), 'missing tonal')
  assert(events.some(event => event.kind === 'noiseTexture'), 'missing noise')
  const tonal = events.find(event => event.kind === 'tonalTexture')
  assert(tonal?.pitch === 440, `pitch ${tonal?.pitch}`)
  for (let i = 1; i < events.length; i++) {
    assert(events[i].start >= events[i - 1].end - 1e-4, 'events overlap')
  }
}

function checkDenseRollStaysImpacts() {
  const n = 48
  const transientEnergy = new Float32Array(n).fill(0.55)
  for (const peak of [3, 16, 29, 42]) {
    transientEnergy[peak] = 1
    if (peak > 0) transientEnergy[peak - 1] = 0.8
    if (peak + 1 < n) transientEnergy[peak + 1] = 0.8
  }
  for (const valley of [9, 22, 35]) transientEnergy[valley] = 0.4
  const events = segmentReferenceEvents({
    transientEnergy,
    tonalEnergy: new Float32Array(n),
    noiseEnergy: new Float32Array(n),
    frameFlux: new Float32Array(n).fill(0.1),
    sampleRate: 44100,
    hopSize: 512,
    frameCount: n,
  })
  const impacts = events.filter(event => event.kind === 'impact')
  assert(impacts.length >= 3, `roll collapsed to ${impacts.map(event => event.kind).join(',')}`)
  for (const impact of impacts) {
    assert(impact.end - impact.start <= 0.18 + 1e-3, `impact longer than 180ms: ${impact.end - impact.start}`)
  }
}

function checkShallowRippleStaysTexture() {
  const n = 40
  const transientEnergy = new Float32Array(n).fill(1)
  for (let i = 7; i < n; i += 8) transientEnergy[i] = 0.95
  const events = segmentReferenceEvents({
    transientEnergy,
    tonalEnergy: new Float32Array(n),
    noiseEnergy: new Float32Array(n),
    frameFlux: new Float32Array(n).fill(0.1),
    sampleRate: 44100,
    hopSize: 512,
    frameCount: n,
  })
  assert(events.every(event => event.kind !== 'impact'), 'shallow ripple became impacts')
}

function checkLongTransientIsTexture() {
  const n = 40
  const events = segmentReferenceEvents({
    transientEnergy: new Float32Array(n).fill(1),
    tonalEnergy: new Float32Array(n),
    noiseEnergy: new Float32Array(n),
    frameFlux: new Float32Array(n).fill(0.1),
    sampleRate: 44100,
    hopSize: 512,
    frameCount: n,
  })
  assert(events.every(event => event.kind !== 'impact'), 'long transient stayed an impact')
  assert(events.some(event => event.kind === 'noiseTexture'), 'expected noise texture')
}

function checkGate() {
  const n = 30
  const tonalEnergy = new Float32Array(n).fill(0.05)
  for (let i = 10; i < 20; i++) tonalEnergy[i] = 1
  const zeros = new Float32Array(n)
  const base = {
    transientEnergy: zeros,
    tonalEnergy,
    noiseEnergy: zeros,
    frameFlux: new Float32Array(n),
    sampleRate: 44100,
    hopSize: 512,
    frameCount: n,
  }
  const open = segmentReferenceEvents(base, { energyGate: 0.02, impactShare: 0.42 })
  const closed = segmentReferenceEvents(base, { energyGate: 0.2, impactShare: 0.42 })
  const duration = (events: ReferenceEvent[]) => events.reduce((total, event) => total + event.end - event.start, 0)
  assert(duration(open) > duration(closed), 'gate did not drop quiet frames')
}

function checkImpactTimesFollowEvents() {
  const frameCount = 16
  const analysis = {
    duration: frameCount * 512 / 44100,
    sampleRate: 44100,
    frameCount,
    hopSize: 512,
    lowEnergy: new Float32Array(frameCount),
    midEnergy: new Float32Array(frameCount),
    highEnergy: new Float32Array(frameCount),
    globalEnvelope: new Float32Array(frameCount),
    impactIndices: [],
    impactTimes: [],
    tonalityScore: 0.5,
    pitchCurve: new Float32Array(frameCount),
    pitchConfidence: new Float32Array(frameCount),
    transientEnergy: new Float32Array(frameCount),
    tonalEnergy: new Float32Array(frameCount),
    noiseEnergy: new Float32Array(frameCount),
    frameFlux: new Float32Array(frameCount),
    events: [],
  } satisfies ReferenceAnalysis
  analysis.transientEnergy[2] = 4
  analysis.transientEnergy[3] = 1
  const applied = applyReferenceEvents(analysis, [{
    id: 'ev-hit',
    kind: 'impact',
    start: 2 * 512 / 44100,
    end: 4 * 512 / 44100,
    flux: 0.5,
    transientEnergy: 2,
    tonalEnergy: 0,
    noiseEnergy: 0,
  }])
  assert(applied.impactTimes.length === 1, 'impact time not derived')
  assert(Math.abs(applied.impactTimes[0] - 2 * 512 / 44100) < 1e-6, 'peak frame missed')
  const texture = applyReferenceEvents(analysis, [{
    id: 'ev-bed',
    kind: 'tonalTexture',
    start: 0,
    end: 0.1,
    flux: 0.1,
    transientEnergy: 0,
    tonalEnergy: 1,
    noiseEnergy: 0,
  }])
  assert(texture.impactTimes.length === 0, 'texture should not fire an impact marker')
}

function checkSinePitch() {
  const sampleRate = 44100
  const data = sine(440, 1.2, sampleRate, 0.6)
  const frameCount = Math.floor(data.length / ANALYSIS_HOP_SIZE)
  const pitchCurve = new Float32Array(frameCount)
  const pitchConfidence = new Float32Array(frameCount)
  detectPitchCurve(data, sampleRate, ANALYSIS_HOP_SIZE, frameCount, pitchCurve, pitchConfidence)
  const pcm = analyzeReferencePcm(data, sampleRate)
  const events = segmentReferenceEvents({
    ...pcm,
    sampleRate,
    pitchCurve,
    pitchConfidence,
  })
  const tonal = events.find(event => event.kind === 'tonalTexture')
  const detected = pitchCurve.filter(hz => hz > 0).length
  assert(tonal?.pitch !== undefined && Math.abs(tonal.pitch - 440) < 40, `sine pitch ${tonal?.pitch} detectedFrames ${detected}`)
}

checkSinePitch()
checkBandsAndSine()
checkImpulses()
checkNoise()
checkSilence()
checkCrafted()
checkDenseRollStaysImpacts()
checkShallowRippleStaysTexture()
checkLongTransientIsTexture()
checkGate()
checkImpactTimesFollowEvents()
console.log('referenceAnalysis tests passed')
