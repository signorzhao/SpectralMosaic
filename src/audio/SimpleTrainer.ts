/**
 * SimpleTrainer - 4D 逻辑回归训练器
 * 
 * 用于 Tonal/Noise 分类的自适应学习：
 * - 输入特征：Flatness + Stability + Periodicity + ZCR
 * - 输出：概率 (0=Tonal, 1=Noise)
 * - 训练方式：梯度下降
 */

// 4D 模型权重接口
export interface ModelWeights {
  w_flatness: number      // (+) Flatness 权重 - 高 = 更像 Noise
  w_stability: number     // (+) Stability 权重 - 高 = 更像 Noise
  w_periodicity: number   // (-) Periodicity 权重 - 高 = 更像 Tonal (负权重!)
  w_zcr: number           // (+) ZCR Variance 权重 - 高 = 更像 Noise
  bias: number            // 偏差
}

// 4D 训练样本接口
export interface TrainingSample {
  flatness: number
  stability: number
  periodicity: number
  zcr: number
  label: 0 | 1  // 0 = Tonal, 1 = Noise
}

// 导出的模型格式
export interface ExportedModel {
  version: string
  timestamp: number
  weights: ModelWeights
  trainingStats: {
    sampleCount: number
    accuracy: number
  }
}

// 默认权重（4D 归一化后的经验值）
// 
// 权重分层策略：
// - 主将：Flatness (4.0) 和 Periodicity (-5.0) - 最重要的判据
// - 副将：Stability (2.0) 和 ZCR (1.5) - 辅助微调
//
// 决策逻辑：
// - Tonal: 低 Flatness + 高 Periodicity + 低 Stability + 低 ZCR
// - Noise: 高 Flatness + 低 Periodicity + 高 Stability + 高 ZCR
const DEFAULT_WEIGHTS: ModelWeights = {
  w_flatness: 4.0,      // 主将：能量分布是基础判据
  w_stability: 2.0,     // 副将：辅助检测瞬态
  w_periodicity: -5.0,  // 主将：最强的 Tonal 指标（负权重！）
  w_zcr: 1.5,           // 副将：辅助检测粗糙质感
  bias: -1.0,           // 稍微偏向 Tonal
}

export class SimpleTrainer {
  private weights: ModelWeights
  private learningRate: number
  private trainingHistory: TrainingSample[] = []

  constructor(weights?: ModelWeights, learningRate = 0.1) {
    this.weights = weights ? { ...weights } : { ...DEFAULT_WEIGHTS }
    this.learningRate = learningRate
  }

  /**
   * Sigmoid 激活函数
   * 将线性组合压缩到 0-1 范围
   */
  private sigmoid(z: number): number {
    // 防止数值溢出
    if (z > 20) return 1
    if (z < -20) return 0
    return 1 / (1 + Math.exp(-z))
  }

  /**
   * 4D 预测函数 (Inference)
   * 返回概率: 0 (Tonal) -> 1 (Noise)
   */
  predict(flatness: number, stability: number, periodicity: number = 0.5, zcr: number = 0.5): number {
    // 线性组合: z = w1*x1 + w2*x2 + w3*x3 + w4*x4 + b
    const z = (this.weights.w_flatness * flatness) +
              (this.weights.w_stability * stability) +
              (this.weights.w_periodicity * periodicity) +  // 注意：负权重
              (this.weights.w_zcr * zcr) +
              this.weights.bias
    
    return this.sigmoid(z)
  }

  /**
   * 分类函数
   * 返回 true=Noise, false=Tonal
   */
  classify(flatness: number, stability: number, periodicity: number = 0.5, zcr: number = 0.5, threshold = 0.5): boolean {
    return this.predict(flatness, stability, periodicity, zcr) >= threshold
  }

  /**
   * 判断是否为 Tonal
   */
  isTonal(flatness: number, stability: number, periodicity: number = 0.5, zcr: number = 0.5, threshold = 0.5): boolean {
    return this.predict(flatness, stability, periodicity, zcr) < threshold
  }

  /**
   * 4D 训练模型
   * 使用梯度下降算法优化权重
   */
  train(samples: TrainingSample[], epochs = 1000): void {
    if (samples.length === 0) {
      console.warn('[SimpleTrainer] No samples to train on')
      return
    }

    // 保存训练历史
    this.trainingHistory = [...samples]

    console.log(`[SimpleTrainer] Training 4D model with ${samples.length} samples...`)
    
    // 梯度下降迭代
    for (let epoch = 0; epoch < epochs; epoch++) {
      let dw1 = 0, dw2 = 0, dw3 = 0, dw4 = 0, db = 0
      let totalLoss = 0

      for (const sample of samples) {
        // 前向传播
        const prediction = this.predict(
          sample.flatness, 
          sample.stability, 
          sample.periodicity, 
          sample.zcr
        )
        const error = prediction - sample.label

        // 计算损失 (Binary Cross Entropy)
        const eps = 1e-7
        totalLoss += -sample.label * Math.log(prediction + eps) - 
                     (1 - sample.label) * Math.log(1 - prediction + eps)

        // 计算梯度
        dw1 += error * sample.flatness
        dw2 += error * sample.stability
        dw3 += error * sample.periodicity
        dw4 += error * sample.zcr
        db += error
      }

      // 更新权重
      const n = samples.length
      this.weights.w_flatness -= (this.learningRate * dw1) / n
      this.weights.w_stability -= (this.learningRate * dw2) / n
      this.weights.w_periodicity -= (this.learningRate * dw3) / n
      this.weights.w_zcr -= (this.learningRate * dw4) / n
      this.weights.bias -= (this.learningRate * db) / n

      // 每 200 轮打印一次损失
      if (epoch % 200 === 0 || epoch === epochs - 1) {
        const avgLoss = totalLoss / n
        console.log(`[SimpleTrainer] Epoch ${epoch}: Loss = ${avgLoss.toFixed(4)}`)
      }
    }

    console.log('[SimpleTrainer] Training complete!')
    console.log('[SimpleTrainer] Final weights:', this.weights)
  }

  /**
   * 计算当前模型在样本上的准确率
   */
  getAccuracy(samples: TrainingSample[]): number {
    if (samples.length === 0) return 0

    let correct = 0
    for (const sample of samples) {
      const predicted = this.classify(
        sample.flatness, 
        sample.stability, 
        sample.periodicity, 
        sample.zcr
      ) ? 1 : 0
      if (predicted === sample.label) {
        correct++
      }
    }
    return correct / samples.length
  }

  /**
   * 获取当前权重
   */
  getWeights(): ModelWeights {
    return { ...this.weights }
  }

  /**
   * 设置权重
   */
  setWeights(weights: ModelWeights): void {
    this.weights = { ...weights }
  }

  /**
   * 重置为默认权重
   */
  reset(): void {
    this.weights = { ...DEFAULT_WEIGHTS }
    this.trainingHistory = []
  }

  /**
   * 导出模型为 JSON
   */
  exportModel(): ExportedModel {
    const accuracy = this.trainingHistory.length > 0 
      ? this.getAccuracy(this.trainingHistory)
      : 0

    return {
      version: '2.0',  // 4D 版本
      timestamp: Date.now(),
      weights: { ...this.weights },
      trainingStats: {
        sampleCount: this.trainingHistory.length,
        accuracy,
      },
    }
  }

  /**
   * 从 JSON 导入模型
   * 兼容旧版 2D 模型
   */
  static fromExportedModel(model: ExportedModel, existingTrainer?: SimpleTrainer): SimpleTrainer {
    // 检查是否是旧版 2D 模型
    const weights = model.weights as ModelWeights & { w_periodicity?: number; w_zcr?: number }
    
    // 如果是旧版模型，补充默认的新权重
    if (weights.w_periodicity === undefined) {
      weights.w_periodicity = DEFAULT_WEIGHTS.w_periodicity
    }
    if (weights.w_zcr === undefined) {
      weights.w_zcr = DEFAULT_WEIGHTS.w_zcr
    }
    
    if (existingTrainer) {
      existingTrainer.setWeights(weights as ModelWeights)
      console.log(`[SimpleTrainer] Updated existing trainer with model (v${model.version}), trained on ${model.trainingStats.sampleCount} samples, accuracy: ${(model.trainingStats.accuracy * 100).toFixed(1)}%`)
      return existingTrainer
    }
    
    const trainer = new SimpleTrainer(weights as ModelWeights)
    console.log(`[SimpleTrainer] Loaded model (v${model.version}), trained on ${model.trainingStats.sampleCount} samples, accuracy: ${(model.trainingStats.accuracy * 100).toFixed(1)}%`)
    return trainer
  }
}

// 单例实例（全局共享）
let globalTrainer: SimpleTrainer | null = null

export function getGlobalTrainer(): SimpleTrainer {
  if (!globalTrainer) {
    globalTrainer = new SimpleTrainer()
  }
  return globalTrainer
}

export function setGlobalTrainer(trainer: SimpleTrainer): void {
  globalTrainer = trainer
}
