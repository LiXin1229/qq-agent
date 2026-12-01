import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { copyFile, lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { existsSync, readJson, writeJson } from '../core/store.js'
import type { GroupFileSource } from './ports.js'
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

export function validInputName(name: string): boolean {
  return name.length > 0 && Buffer.byteLength(name) <= 240 && !/[<>:"/\\|?*\x00-\x1f\x7f]/.test(name) &&
    !/[. ]$/.test(name) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)
}

export function validWorkspaceFile(path: string): boolean {
  return path.split('/').every(validInputName)
}

/** 创建任务子目录，拒绝沿目录联接或符号链接离开根目录。 */
async function inputDirectory(root: string, parts: string[]): Promise<string> {
  let directory = await realpath(root)
  for (const part of parts) {
    directory = join(directory, part)
    await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    if (!(await lstat(directory)).isDirectory() || await realpath(directory) !== directory) {
      throw new Error('任务输入目录不可用')
    }
  }
  return directory
}

async function publishInput(destination: string, write: (temp: string) => Promise<void>, check: () => void) {
  const temp = join(dirname(destination), `${randomUUID()}.tmp`)
  try {
    await write(temp)
    check()
    await rename(temp, destination)
  } finally {
    await rm(temp, { force: true })
  }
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
    /** 持久化原件，然后在需要时为当前 DSH 工作区准备一份副本。 */
    async prepareFileInput(job: Job & { dsh: NonNullable<Job['dsh']> }, cwd: string,
      source: GroupFileSource & { at: number; uid: string }, fetchFile: () => Promise<Uint8Array>, check: () => void) {
      const { chatId, mid, name, at, uid } = source
      if (!validInputName(name)) throw new Error('文件名无法保存')
      const key = digest([job.dsh.ownerUin, job.dsh.botUin, chatId, mid, name, at, uid])
      const id = `inputs/${key}/${name}`
      const storageId = basename(jobDir(job))
      const directory = await inputDirectory(base, [...(root === base ? [] : [basename(root)]), 'jobs', storageId, 'inputs', key])
      const original = join(directory, name)
      const info = await lstat(original).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (info && !info.isFile()) throw new Error('任务原文件路径不可用')
      check()
      if (!info?.size) {
        const data = await fetchFile()
        check()
        if (!data.byteLength) throw new Error('QQ 文件没有内容')
        await publishInput(original, temp => writeFile(temp, data, { flag: 'wx' }), check)
      }
      check()
      if (!job.dsh.inputFiles?.some(file => file.id === id)) {
        job.dsh.inputFiles = [...(job.dsh.inputFiles ?? []), { id, chatId, mid, name, at, uid }]
        save()
      }

      const workspace = await realpath(cwd)
      let path = childPath(workspace, original)
      if (!path) {
        const input = await inputDirectory(workspace, ['qq-inputs', storageId, key])
        const destination = join(input, name)
        await publishInput(destination, temp => copyFile(original, temp), check)
        path = childPath(workspace, destination)
      }
      check()
      if (!path) throw new Error('无法准备 DSH 工作区输入文件')
      return path.split(sep).join('/')
    },
    /** 用已归档的任务内路径查找文件；始终核对目标真实位置。 */
    async artifact(job: { storageId?: string; dsh?: { artifacts?: string[] } }, id: string) {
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
    /** 用快照实际写入的字节寻址，相同内容始终复用原归档。 */
    async archiveCurrent(job: Job, cwd: string, path: string, current: () => boolean): Promise<string> {
      if (!validWorkspaceFile(path)) throw new Error('文件必须使用工作区内的相对路径')
      const workspace = await realpath(cwd)
      const source = join(workspace, path)
      const before = await lstat(source, { bigint: true })
      if (!before.isFile() || await realpath(source) !== source) throw new Error('工作区文件不可用')
      const storageId = basename(jobDir(job))
      const directory = await inputDirectory(base, [...(root === base ? [] : [basename(root)]), 'jobs', storageId, 'artifacts'])
      const temp = join(directory, `${randomUUID()}.tmp`)
      const handle = await open(source, 'r')
      try {
        const opened = await handle.stat({ bigint: true })
        if (!opened.isFile() || opened.ino !== before.ino || await realpath(source) !== source) throw new Error('工作区文件不可用')
        const hash = createHash('sha256')
        await pipeline(handle.createReadStream({ autoClose: false }), async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            hash.update(chunk)
            yield chunk
          }
        }, createWriteStream(temp, { flags: 'wx' }))
        const after = await lstat(source, { bigint: true })
        if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size ||
            after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs || await realpath(source) !== source || !current()) {
          throw new Error('发布时工作区文件或任务已变更')
        }
        const revision = digest(['current-file', path, hash.digest('hex')]).slice(0, 16)
        const versionDir = await inputDirectory(directory, [revision])
        const destination = join(versionDir, basename(path))
        if (!current()) throw new Error('任务已变更')
        if (!existsSync(destination)) await rename(temp, destination)
        if (!(await lstat(destination)).isFile() || await realpath(destination) !== destination) {
          throw new Error('归档副本不可用')
        }
        return `artifacts/${revision}/${basename(path)}`
      } finally {
        await handle.close()
        await rm(temp, { force: true })
      }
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
