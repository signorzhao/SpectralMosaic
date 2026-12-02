import type { Slice } from '../types'

/** 起音够靠前、而且比后面更响，才在冲击窗口里优先选用。 */
export const ATTACK_CLEAR = 0.45

/**
 * 0 = 能量靠后或前后一样响，1 = 能量集中在开头约 30ms。
 * 只看这条切片自己的波形，不改切片边界。
 */
export function measureAttackScore(samples: ArrayLike<number>, sampleRate: number): number {
  const n = samples.length
  if (n < 8 || !(sampleRate > 0)) return 0
  const attackN = Math.min(n, Math.max(1, Math.floor(sampleRate * 0.03)))
  let attackEnergy = 0
  let peak = 0
  let peakAt = 0
  for (let i = 0; i < n; i++) {
    const value = samples[i] || 0
    const abs = value < 0 ? -value : value
    if (i < attackN) attackEnergy += value * value
    if (abs > peak) {
      peak = abs
      peakAt = i
    }
  }
  const attackRms = Math.sqrt(attackEnergy / attackN)
  const laterStart = Math.min(
    Math.max(attackN, Math.floor(sampleRate * 0.06)),
    Math.max(0, n - 1),
  )
  const laterN = Math.min(attackN, n - laterStart)
  let laterEnergy = 0
  for (let i = 0; i < laterN; i++) {
    const value = samples[laterStart + i] || 0
    laterEnergy += value * value
  }
  const laterRms = laterN > 0 ? Math.sqrt(laterEnergy / laterN) : 0
  const contrast = attackRms / (attackRms + laterRms + 1e-8)
  const contrastScore = Math.max(0, (contrast - 0.45) / 0.55)
  const peakSec = peakAt / sampleRate
  const peakEarly = peakSec <= 0.04 ? 1 : peakSec <= 0.08 ? 0.45 : 0.1
  return Math.max(0, Math.min(1, contrastScore * peakEarly))
}

export function measureBufferAttackScore(buffer: AudioBuffer): number {
  if (!buffer || buffer.length === 0) return 0
  return measureAttackScore(buffer.getChannelData(0), buffer.sampleRate)
}

export function clearAttackSlices<T extends { attackScore?: number }>(slices: readonly T[]): T[] {
  return slices.filter(slice => (slice.attackScore ?? 0) >= ATTACK_CLEAR)
}

/** 冲击窗口里按起音加权抽切片。没有候选时返回 null。 */
export function pickImpactSlice<T extends { attackScore?: number }>(
  pool: readonly T[],
  random: () => number = Math.random,
): T | null {
  if (pool.length === 0) return null
  const weights = pool.map(slice => Math.max(0.05, slice.attackScore ?? 0))
  let total = 0
  for (const weight of weights) total += weight
  let cursor = Math.min(1, Math.max(0, random())) * total
  for (let i = 0; i < pool.length; i++) {
    cursor -= weights[i]
    if (cursor <= 0) return pool[i]
  }
  return pool[pool.length - 1]
}

/**
 * 冲击从切片开头播，才能听到起音。
 * 纹理仍用原来的随机偏移，避开梳状滤波。
 */
export function grainStartOffset(
  isImpact: boolean,
  bufferDuration: number,
  grainDuration: number,
  random: number,
): number {
  if (isImpact) return 0
  const maxOffset = Math.max(0, bufferDuration - grainDuration)
  if (!(maxOffset > 0)) return 0
  const unit = Math.min(1, Math.max(0, random))
  return unit * maxOffset * 0.5
}

export function attackPoolForBand(
  noise: readonly Slice[],
  tonal: readonly Slice[],
): Slice[] {
  return clearAttackSlices([...noise, ...tonal])
}
