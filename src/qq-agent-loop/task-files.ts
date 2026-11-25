import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { ensureDir, existsSync, readJson, writeJson } from '../core/store.js'
import type { Job } from './types.js'

export interface ImageReference {
  /** 同一对 QQ 账号下的一条消息，以及判断消息是否仍存在所需的字段。 */
  key: string
  chatId: string
  mid: string
  at: number
  uid: string
}

export interface ImageDescription {
  index: number
  text: string
  description: string
}

/** 按账号、会话和 QQ 消息标识寻址，任务可引用同一份结果。 */
export function imageReference(ownerUin: string, botUin: string, message: Omit<ImageReference, 'key'>): ImageReference {
  const { chatId, mid, at, uid } = message
  return { key: digest([ownerUin, botUin, chatId, mid, at, uid]), chatId, mid, at, uid }
}

/** 以结构化字段计算稳定文件名。 */
function digest(value: (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** 保证回传路径是工作目录内的普通相对路径。 */
function childPath(root: string, file: string): string | null {
  const path = relative(root, file)
  return path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path) ? path : null
}

/** QQ 消息识图缓存及每个任务的引用与交付物。 */
export function createTaskFiles(stateFile: string, save: () => void, now: () => number) {
  const base = dirname(stateFile)
  const root = basename(stateFile) === 'agent.json' ? base : join(base, basename(stateFile, '.json'))

  /** 旧任务第一次有文件时再分配稳定 ID，并先保存任务索引。 */
  function jobDir(job: Job): string {
    if (!job.storageId || !/^[\da-f-]{36}$/i.test(job.storageId)) {
      const previous = job.storageId
      job.storageId = randomUUID()
      try { save() } catch (error) { job.storageId = previous; throw error }
    }
    return join(root, 'jobs', job.storageId)
  }

  /** 找到当前账号与来源消息的独立识图记录。 */
  function imageFile(ref: ImageReference): string {
    return join(root, 'image-results', ref.key.slice(0, 2), `${ref.key}.json`)
  }

  /** 缓存按图片序号增量合并，识别失败时保留之前的成功结果。 */
  function readImage(ref: ImageReference): ImageDescription[] {
    const entry = readJson<{ images?: ImageDescription[] }>(imageFile(ref), {})
    return Array.isArray(entry?.images) ? entry.images.filter(result => result && Number.isInteger(result.index) &&
      result.index > 0 && typeof result.text === 'string' && typeof result.description === 'string') : []
  }

  return {
    readImage,
    /** 纯文档任务可以直接在自己的目录里执行。 */
    workspace(job: Job): string {
      return ensureDir(resolve(jobDir(job), 'workspace'))
    },
    /** 用已归档的任务内路径查找文件；始终核对目标真实位置。 */
    async artifact(job: Job, id: string) {
      if (!job.dsh?.artifacts?.includes(id) || !job.storageId || !/^[\da-f-]{36}$/i.test(job.storageId) ||
          !/^artifacts\/[\da-f]{16}\/[^/\\:]+$/i.test(id)) return null
      try {
        const directory = join(root, 'jobs', job.storageId)
        const jobsRoot = await realpath(join(root, 'jobs'))
        const actualDir = await realpath(directory)
        if (childPath(jobsRoot, actualDir) !== job.storageId) return null
        const actual = await realpath(resolve(actualDir, id))
        if (childPath(actualDir, actual)?.split(sep).join('/') !== id) return null
        const info = await lstat(actual)
        return info.isFile() ? { id, path: actual, name: basename(actual), bytes: info.size } : null
      } catch {
        return null
      }
    },
    imageLinks(job: Job): ImageReference[] {
      if (!job.storageId || !/^[\da-f-]{36}$/i.test(job.storageId)) return []
      const refs = readJson<ImageReference[]>(join(root, 'jobs', job.storageId, 'images.json'), [])
      return Array.isArray(refs) ? refs.filter(ref => ref && typeof ref.key === 'string') : []
    },
    writeImage(ref: ImageReference, images: ImageDescription[]): ImageDescription[] {
      const merged = new Map(readImage(ref).map(result => [result.index, result]))
      for (const image of images) merged.set(image.index, image)
      const result = [...merged.values()].sort((left, right) => left.index - right.index)
      writeJson(imageFile(ref), { source: ref, recognizedAt: now(), images: result })
      return result
    },
    linkImages(job: Job, refs: ImageReference[]): void {
      if (!refs.length) return
      const path = join(jobDir(job), 'images.json')
      const previous = readJson<ImageReference[]>(path, [])
      const items = new Map((Array.isArray(previous) ? previous : []).filter(ref => ref && typeof ref.key === 'string')
        .map(ref => [ref.key, ref]))
      const oldSize = items.size
      for (const ref of refs) items.set(ref.key, ref)
      if (items.size !== oldSize) writeJson(path, [...items.values()])
    },
    async archive(job: Job, cwd: string, turn: string, paths: string[], current: () => boolean) {
      const artifacts: string[] = []
      const skipped: string[] = []
      const workspace = await realpath(cwd)
      for (const filename of new Set(paths)) {
        if (!current()) break
        try {
          const candidate = resolve(workspace, filename)
          const file = await realpath(candidate)
          const name = childPath(workspace, file)
          if (!name) throw new Error('文件不在任务工作区')
          const info = await lstat(file)
          if (!info.isFile()) throw new Error('只归档普通文件')
          if (!current()) break

          const local = join('artifacts', digest([turn, name]).slice(0, 16), basename(name))
          const destination = join(jobDir(job), local)
          if (!existsSync(destination)) {
            const temp = `${destination}.${randomUUID()}.tmp`
            await mkdir(dirname(destination), { recursive: true })
            try {
              await copyFile(file, temp)
              if (!current()) break
              // 恢复同一轮时沿用已归档的版本。
              if (!existsSync(destination)) await rename(temp, destination)
            } finally {
              await rm(temp, { force: true })
            }
          }
          artifacts.push(local.split(sep).join('/'))
        } catch {
          skipped.push(basename(filename))
        }
      }
      return { artifacts: [...new Set(artifacts)], skipped }
    },
  }
}

export type TaskFiles = ReturnType<typeof createTaskFiles>
