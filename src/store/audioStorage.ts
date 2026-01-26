/**
 * 音频文件持久化存储 (IndexedDB)
 * 记住上次导入的参考音频和素材文件
 */

const DB_NAME = 'spectral-mosaic-audio'
const DB_VERSION = 1

const STORES = {
  REFERENCE: 'reference',
  SOURCES: 'sources',
} as const

interface StoredAudioFile {
  id: string
  name: string
  arrayBuffer: ArrayBuffer
  timestamp: number
}

/**
 * 打开数据库
 */
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
    
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result
      
      // 创建参考音频存储
      if (!db.objectStoreNames.contains(STORES.REFERENCE)) {
        db.createObjectStore(STORES.REFERENCE, { keyPath: 'id' })
      }
      
      // 创建素材文件存储
      if (!db.objectStoreNames.contains(STORES.SOURCES)) {
        db.createObjectStore(STORES.SOURCES, { keyPath: 'id' })
      }
    }
  })
}

/**
 * 保存参考音频
 */
export async function saveReferenceAudio(name: string, arrayBuffer: ArrayBuffer): Promise<void> {
  const db = await openDB()
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.REFERENCE, 'readwrite')
    const store = tx.objectStore(STORES.REFERENCE)
    
    // 先清空旧数据，只保留一个参考
    const clearRequest = store.clear()
    
    clearRequest.onsuccess = () => {
      const data: StoredAudioFile = {
        id: 'reference',
        name,
        arrayBuffer,
        timestamp: Date.now(),
      }
      
      const addRequest = store.add(data)
      addRequest.onerror = () => reject(addRequest.error)
      addRequest.onsuccess = () => resolve()
    }
    
    clearRequest.onerror = () => reject(clearRequest.error)
    
    tx.oncomplete = () => db.close()
  })
}

/**
 * 获取参考音频
 */
export async function getReferenceAudio(): Promise<{ name: string; arrayBuffer: ArrayBuffer } | null> {
  const db = await openDB()
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.REFERENCE, 'readonly')
    const store = tx.objectStore(STORES.REFERENCE)
    
    const request = store.get('reference')
    
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const result = request.result as StoredAudioFile | undefined
      if (result) {
        resolve({ name: result.name, arrayBuffer: result.arrayBuffer })
      } else {
        resolve(null)
      }
    }
    
    tx.oncomplete = () => db.close()
  })
}

/**
 * 保存素材文件
 */
export async function saveSourceFile(name: string, arrayBuffer: ArrayBuffer): Promise<void> {
  const db = await openDB()
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.SOURCES, 'readwrite')
    const store = tx.objectStore(STORES.SOURCES)
    
    const data: StoredAudioFile = {
      id: name, // 使用文件名作为 ID
      name,
      arrayBuffer,
      timestamp: Date.now(),
    }
    
    const request = store.put(data) // put 会更新已存在的记录
    
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve()
    
    tx.oncomplete = () => db.close()
  })
}

/**
 * 获取所有素材文件
 */
export async function getAllSourceFiles(): Promise<Array<{ name: string; arrayBuffer: ArrayBuffer }>> {
  const db = await openDB()
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.SOURCES, 'readonly')
    const store = tx.objectStore(STORES.SOURCES)
    
    const request = store.getAll()
    
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const results = request.result as StoredAudioFile[]
      resolve(results.map(r => ({ name: r.name, arrayBuffer: r.arrayBuffer })))
    }
    
    tx.oncomplete = () => db.close()
  })
}

/**
 * 删除素材文件
 */
export async function deleteSourceFile(name: string): Promise<void> {
  const db = await openDB()
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.SOURCES, 'readwrite')
    const store = tx.objectStore(STORES.SOURCES)
    
    const request = store.delete(name)
    
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve()
    
    tx.oncomplete = () => db.close()
  })
}

/**
 * 清空所有素材文件
 */
export async function clearAllSourceFiles(): Promise<void> {
  const db = await openDB()
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.SOURCES, 'readwrite')
    const store = tx.objectStore(STORES.SOURCES)
    
    const request = store.clear()
    
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve()
    
    tx.oncomplete = () => db.close()
  })
}

/**
 * 清空所有数据
 */
export async function clearAllData(): Promise<void> {
  const db = await openDB()
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORES.REFERENCE, STORES.SOURCES], 'readwrite')
    
    tx.objectStore(STORES.REFERENCE).clear()
    tx.objectStore(STORES.SOURCES).clear()
    
    tx.onerror = () => reject(tx.error)
    tx.oncomplete = () => {
      db.close()
      resolve()
    }
  })
}
