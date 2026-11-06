// Luma · 数据目录与 JSON 读写（本层不依赖任何 DSH / OneBot 代码）
//
// 所有落盘的东西都放 %USERPROFILE%\.dsh\plugins-data\luma\ 下，重装升级不丢。
// 写文件一律「先写临时文件再改名」，避免进程被强杀时留下半截 JSON。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export { existsSync }

/**
 * DSH 主目录：优先读环境变量 DSH_HOME，否则用 ~/.dsh。
 * @returns DSH 数据根目录的绝对路径。
 */
export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/**
 * 插件数据目录：默认 ~/.dsh/plugins-data/luma/，可用 LUMA_DATA_DIR 覆盖（测试用）。
 * @param parts 依次拼在数据目录后面的子路径。
 * @returns 拼好的绝对路径（不保证存在）。
 */
export function dataDir(...parts: string[]): string {
  const base = process.env.LUMA_DATA_DIR || join(dshHome(), 'plugins-data', 'luma')
  return join(base, ...parts)
}

/**
 * 配置文件路径：~/.dsh/plugins-data/luma/config.json。
 * @returns 绝对路径（不保证存在）。
 */
export function configFile(): string {
  return dataDir('config.json')
}

/**
 * 确保目录存在（递归创建）。
 * @param path 目标目录。
 * @returns 同一个路径，方便链式使用。
 */
export function ensureDir(path: string): string {
  mkdirSync(path, { recursive: true })
  return path
}

/**
 * 读 JSON 文件；文件不存在、内容坏掉、字段类型不对都退回 fallback，不抛异常。
 * @param file 文件绝对路径。
 * @param fallback 默认值（传函数则每次现算）。
 * @returns 解析出的值或 fallback。
 */
export function readJson<T>(file: string, fallback: T): T {
  try {
    let text = readFileSync(file, 'utf8')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

/**
 * 写 JSON 文件（UTF-8、2 空格缩进、先写临时文件再改名）。
 * @param file 文件绝对路径，父目录会自动创建。
 * @param value 任意可序列化值。
 * @returns 无。
 */
export function writeJson(file: string, value: unknown): void {
  ensureDir(dirname(file))
  const tmp = `${file}.tmp-${process.pid}`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(tmp, file)
}
