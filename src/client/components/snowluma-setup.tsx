// Luma · 设置向导与「修改」页共用的两块内容：SnowLuma 目录配置、助理号接入。
// 只做展示与按钮布局（返回的是一组 <li>，由调用方放进自己的列表），状态和请求都由调用方持有。

import * as React from 'react'

import type { SnowLumaProcess } from '../api'
import type { GatewayCheckHint } from '../utils/wizard-gateway'
import { TextInput } from '../ui'
import { canInjectProcess, describeProcess, isKnownQQ } from '../utils/wizard-attach'
import { HelpTip } from './help-tip'
// 两张指引图：下载页长什么样、解压后的目录长什么样。气泡里放缩略图，点开看大图。
import downloadImage from '../../../imgs/下载SnowLuma发布版指引图.png'
import guideImage from '../../../imgs/填SnowLuma路径的指引图.png'

/** 「下载 / 目录 / 协议」三块的输入。 */
export interface SnowLumaDirItemsProps {
  /** 输入框里的目录。 */
  dir: string
  /** 这个目录能不能用（决定「填写目录」是否标完成）。 */
  installed: boolean
  /** 目录检查的提示；没检查或输入已改时为 null。 */
  dirHint: GatewayCheckHint | null
  /** 正在检查目录。 */
  checking: boolean
  /** 改目录。 */
  onDir: (value: string) => void
  /** 点「检查」。 */
  onCheck: () => void
  /** 点缩略图看大图（传入要放大的图片地址）。 */
  onOpenGuide: (src: string) => void
  /** SnowLuma 下载页地址。 */
  downloadPage: string
  /** 是否已同意协议。 */
  consented: boolean
  /** 用户勾选协议后回调（组件不自己记住，调用方负责落盘）。 */
  onConsent: () => void
}

/**
 * 目录配置三块：下载、填写目录、同意协议。
 * @param props 见 SnowLumaDirItemsProps。
 * @returns 三个 <li>。
 */
export function SnowLumaDirItems(props: SnowLumaDirItemsProps): React.ReactElement {
  /** 是否点过下载页链接：点过就把「下载」标为完成。 */
  const [downloaded, setDownloaded] = React.useState(false)
  /** 协议勾选框：必须用户自己点，勾选后才回调。 */
  const [agreed, setAgreed] = React.useState(false)

  return (
    <>
      <li className={downloaded || props.installed ? 'done' : ''}>
        <b>
          下载
          {/* <HelpTip>
            下载 Windows x64 版本
            <br />
            比如 SnowLuma-v2.4.1-win-x64.zip
          </HelpTip> */}
          <HelpTip>
            SnowLuma 上游已停止公开分发，只能从存档仓库下载
            <br />
            https://github.com/XingYunStar/snowluma/releases
            <button type="button" className="luma-guide-thumb" onClick={() => props.onOpenGuide(downloadImage)}>
              <img src={downloadImage} alt="SnowLuma 发布页示例，Assets 里能找到 win-x64.zip" />
            </button>
            下载 SnowLuma-v2.4.2-win-x64.zip
          </HelpTip>
        </b>

        <div className="luma-inline">
          <a
            className="luma-btn"
            href={props.downloadPage}
            target="_blank"
            rel="noreferrer"
            onClick={() => setDownloaded(true)}
          >
            跳转到 SnowLuma 下载页 ↗
          </a>
        </div>
      </li>
      <li className={props.installed ? 'done' : ''}>
        <b>
          填写 SnowLuma 目录
          <HelpTip>
            该目录路径建议纯英文，打开该目录里能直接看到 index.mjs
            <button type="button" className="luma-guide-thumb" onClick={() => props.onOpenGuide(guideImage)}>
              <img src={guideImage} alt="SnowLuma 目录示例，根目录里能看到 index.mjs" />
            </button>
          </HelpTip>
        </b>
        <div className="luma-inline">
          <TextInput placeholder="D:\software\snowluma" value={props.dir} onChange={props.onDir} />
          <button className="luma-btn" disabled={props.checking} onClick={props.onCheck}>
            {props.checking ? '检查中' : '检查'}
          </button>
        </div>
        <p className={`luma-wiz-note${props.dirHint ? ` ${props.dirHint.tone}` : ''}`}>
          {props.dirHint ? props.dirHint.text : '\u00A0'}
        </p>
      </li>
      <li className={props.consented ? 'done' : ''}>
        <b>
          同意协议
          <HelpTip>阅读并同意下面的协议后再启动</HelpTip>
        </b>
        <div className={`luma-wiz-consent${props.consented ? ' done' : ''}`}>
          <div className="luma-wiz-consent-text">
            <b>使用前请阅读</b>
            <ul>
              <li>SnowLuma 属于第三方 QQ 网关，使用非官方客户端存在账号被限制的风险，建议只用小号</li>
              <li>插件只给助手号注入，不会登录、操作你的大号</li>
              <li>协议与风险由你本人阅读并判断，勾选同意表示你已知悉</li>
            </ul>
          </div>
          {props.consented ? (
            <p className="luma-wiz-note ok">✓ 已同意</p>
          ) : (
            <div className="luma-inline">
              <label className="luma-check">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(event) => {
                    if (event.target.checked) {
                      setAgreed(true)
                      props.onConsent()
                    }
                  }}
                />
                <span>我已阅读并同意上述说明</span>
              </label>
            </div>
          )}
        </div>
      </li>
    </>
  )
}

/** 「登录 QQ / 接入助手 QQ 号」两块的输入。 */
export interface AttachItemsProps {
  /** SnowLuma 是否在运行（不在跑时按钮禁用）。 */
  running: boolean
  /** 配置里的助理 QQ 号（用来标出哪一行是助理）。 */
  botQQ: string
  /** 进程列表；null = 还没读过。 */
  processes: SnowLumaProcess[] | null
  /** 正在读进程列表。 */
  listing: boolean
  /** 正在注入 / 撤销。 */
  attaching: boolean
  /** 助理号是否已接入并核对通过。 */
  verified: boolean
  /** 点「查看 / 刷新 QQ 进程」。 */
  onList: () => void
  /** 点某一行的「接入」。 */
  onInject: (proc: SnowLumaProcess) => void
  /** 点某一行的「取消接入」。 */
  onCancel: (proc: SnowLumaProcess) => void
}

/**
 * 助理号接入两块：登录 QQ、查看进程并逐行注入。
 * @param props 见 AttachItemsProps。
 * @returns 两个 <li>。
 */
export function AttachItems(props: AttachItemsProps): React.ReactElement {
  const busy = props.listing || props.attaching

  return (
    <>
      <li className={props.processes && props.processes.length ? 'done' : ''}>
        <b>登录QQ</b>
        <p className="luma-wiz-lead luma-inline">在电脑上登录「给助手使用」的 QQ 号</p>
      </li>
      <li className={props.verified && props.processes && props.processes.length ? 'done' : ''}>
        <b>
          接入助手 QQ 号
          <HelpTip>
            将助手 QQ 号接入后，SnowLuma 可以收到这个 QQ 号的所有消息并且操作部分功能
            <ul className="luma-tip-list">
              <li>首次使用默认只有和管理员私聊的功能</li>
            </ul>
          </HelpTip>
        </b>
        <div className="luma-inline">
          <button className="luma-btn primary" disabled={!props.running || busy} onClick={props.onList}>
            {props.listing ? '正在读取' : props.processes ? '刷新 QQ 进程' : '查看 QQ 进程'}
          </button>
        </div>
        {props.processes && props.processes.length ? (
          <ul className="luma-processes luma-mono">
            {props.processes.map((item) => {
              const line = describeProcess(item, props.botQQ)
              const known = isKnownQQ(item.uin)
              return (
                <li key={item.pid} className={`luma-proc-row${line.bot ? ' bot' : ''}`}>
                  <span className="luma-proc-text">{line.text}</span>
                  {item.injected ? (
                    <button className="luma-btn" disabled={!props.running || busy} onClick={() => props.onCancel(item)}>
                      {busy ? '处理中' : '取消接入'}
                    </button>
                  ) : known ? (
                    <button
                      className="luma-btn"
                      disabled={!canInjectProcess(item, props.running, busy)}
                      onClick={() => props.onInject(item)}
                    >
                      {busy ? '处理中' : '接入'}
                    </button>
                  ) : (
                    <span className="luma-wiz-note">先登录再刷新</span>
                  )}
                </li>
              )
            })}
          </ul>
        ) : null}
      </li>
    </>
  )
}
