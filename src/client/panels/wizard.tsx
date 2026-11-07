// Luma · 「设置向导」模块页：四步走完首次配置。
// 这一层只排布界面与交互（步骤推进、输入校验、进度记忆），
// 配置与宿主动作都由 page.tsx 通过 props 提供，不在这里直接发请求。

import * as React from 'react'

import type { ConfigDraft, SnowLumaProcess, StatusPayload } from '../api'
import { DOWNLOAD_PAGE, checkSnowLumaDir, formatClock } from '../api'
import { Alert, BackGlyph } from '../ui'
import { HelpTip } from '../components/help-tip'
import { checkQQ } from '../utils/wizard-validate'
import type { GatewayDirCheck } from '../utils/wizard-gateway'
import { describeGatewayCheck, isGatewayInstalled } from '../utils/wizard-gateway'
import {
  canLeaveLaunchStep,
  canStartSnowLuma,
  getConsentStorage,
  readConsent,
  rememberConsent,
} from '../utils/wizard-start'
import { canInjectProcess, describeProcess, isKnownQQ } from '../utils/wizard-attach'
// 解压后的目录长什么样：气泡里的缩略图，点开看大图。
import guideImage from '../../../imgs/填SnowLuma路径的指引图.png'

/** 三个步骤的标题，顺序就是向导的推进顺序。 */
const STEPS = ['启动 SnowLuma', '接入助手 QQ 号', '完成'] as const

/** 当前步骤存在这里：刷新页面后回到同一步。 */
const STEP_KEY = 'luma.wizard.step.v3'

/** 正在进行的操作：用来禁用按钮并显示进行中的文字。 */
type Pending = '' | 'save' | 'check' | 'start' | 'password' | 'attach' | 'processes' | 'test'

/** 底部提示：一句话说明 + 是否是出错。 */
interface Toast {
  text: string
  err: boolean
}

/** 「设置向导」需要的全部输入。 */
export interface WizardPanelProps {
  /** 宿主返回的最新状态；还没回来时是 null。 */
  status: StatusPayload | null
  /** 表单当前内容。 */
  draft: ConfigDraft
  /** 改管理员号。 */
  onOwnerQQ: (value: string) => void
  /** 改 SnowLuma 目录。 */
  onDir: (value: string) => void
  /** 保存当前配置；返回是否成功。 */
  onSave: () => Promise<boolean>
  /** 后台启动 SnowLuma。 */
  onStartSnowLuma: () => Promise<{ ok: boolean; message: string }>
  /** 把某一行的 uin 存成助理号，并只注入这个进程。 */
  onAttachProcess: (pid: number, uin: string) => Promise<{ ok: boolean; message: string }>
  /** 撤销某个进程的注入。 */
  onUnload: (pid?: number) => Promise<{ ok: boolean; message: string }>
  /** 读 SnowLuma 看到的 QQ 进程列表。 */
  onListProcesses: () => Promise<{ ok: boolean; message?: string; list: SnowLumaProcess[] }>
  /** 让机器人号给管理员发一条自测消息。 */
  onTestSend: () => Promise<{ ok: boolean; message: string }>
  /** 读控制台密码（空串 = 还没生成）。 */
  onReadPassword: () => Promise<string>
  /** 立刻刷新一次宿主状态。 */
  onRefresh: () => void
  /** 走完向导（切到面板）。 */
  onFinish: () => void
}

/**
 * 读上次停留的步骤；坏值一律回到第一步。
 * @returns 合法步骤下标。
 */
function readStep(): number {
  try {
    const value = Number(localStorage.getItem(STEP_KEY))
    if (Number.isInteger(value) && value >= 0 && value < STEPS.length) return value
  } catch {
    // 隐私模式下读不到 localStorage，按第一步开始
  }
  return 0
}

/**
 * 「设置向导」模块页。
 * @param props 见 WizardPanelProps。
 * @returns 步骤条 + 当前步骤内容 + 底部按钮。
 */
export function WizardPanel(props: WizardPanelProps): React.ReactElement {
  const [step, setStep] = React.useState<number>(readStep)
  const [consented, setConsented] = React.useState<boolean>(() => readConsent(getConsentStorage()))
  /** 协议勾选框：必须用户自己点，手动勾选后才能点「同意」。 */
  const [agreed, setAgreed] = React.useState(false)
  /** 点「显示密码」后拿到的控制台密码（空 = 收起）。 */
  const [password, setPassword] = React.useState('')
  /** 进程列表；null = 还没读过。 */
  const [processes, setProcesses] = React.useState<SnowLumaProcess[] | null>(null)
  /** 进程列表旁边的一句话（出错原因 / 空列表提示）。 */
  const [processNote, setProcessNote] = React.useState('')
  /** 输入框目录的即时检查结果。 */
  const [dirCheck, setDirCheck] = React.useState<GatewayDirCheck | null>(null)
  /** 指引图放大层是否打开。 */
  const [guideOpen, setGuideOpen] = React.useState(false)
  /** 是否点过下载页链接：点过就把「下载 SnowLuma」这一步标为完成。 */
  const [downloaded, setDownloaded] = React.useState(false)
  /** 自测消息是否发送成功：成功后把「自测」这一步标为完成。 */
  const [testOk, setTestOk] = React.useState(false)
  const [pending, setPending] = React.useState<Pending>('')
  const [toast, setToast] = React.useState<Toast | null>(null)
  const toastTimer = React.useRef<number | null>(null)
  /** 进入第 2 步时只自动读一次进程列表，避免每次渲染都请求。 */
  const autoLoaded = React.useRef(false)

  /**
   * 弹一条底部提示，3.2 秒后自动收起。
   * @param text 提示文字。
   * @param err 是否按出错配色。
   * @returns 无。
   */
  const showToast = (text: string, err = false): void => {
    // 空文本没有内容可显示，直接忽略，避免弹出空白提示条
    if (!text) return
    setToast({ text, err })
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 3200)
  }

  // 组件卸载时清掉定时器，避免在已卸载的组件上 setState
  React.useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    },
    [],
  )

  const sl = props.status?.snowluma
  const botQQ = props.draft.botQQ.trim()
  const ownerQQ = props.draft.userQQ.trim()
  const dir = props.draft.snowluma.dir.trim()
  /** 最后一步的校验结果：管理员号必填、5~11 位、且不能和助理号相同。 */
  const qqCheck = checkQQ(props.draft.botQQ, props.draft.userQQ)
  /** 目录能不能用：优先用刚检查的结果，其次用宿主已保存的状态。 */
  const installed = isGatewayInstalled(dir, dirCheck, sl?.installed === true)
  /** 当前目录的检查提示；没检查或输入已改时为 null。 */
  const dirHint = describeGatewayCheck(dir, dirCheck)
  const running = sl?.running === true
  const attach = sl?.attach
  /** 助理号是否已接入并核对通过（内核还没暴露 onebot 状态，先用最近一次接入结论）。 */
  const verified = attach?.ok === true
  const downloadPage = props.status?.downloadPage || DOWNLOAD_PAGE

  /** 当前步骤能不能点「下一步」：由前一阶段的真实状态决定，不能跳步。 */
  const canNext = step === 0 ? canLeaveLaunchStep(installed, running, consented) : step === 1 ? verified : true

  /**
   * 跳到某一步并记进 localStorage（只允许往回跳，往前只能走「下一步」）。
   * @param next 目标步骤下标。
   * @returns 无。
   */
  const go = (next: number): void => {
    const value = Math.max(0, Math.min(STEPS.length - 1, next))
    setStep(value)
    try {
      localStorage.setItem(STEP_KEY, String(value))
    } catch {
      // 隐私模式下写不进去，不影响本次使用
    }
  }

  /**
   * 第 1 步点「检查」：即时校验目录，通过就顺手保存配置。
   * @returns 无。
   */
  const doCheck = async (): Promise<void> => {
    if (!dir) {
      setDirCheck({ dir, installed: false, reason: '先填 SnowLuma 目录', version: '' })
      return
    }
    setPending('check')
    const result = await checkSnowLumaDir(dir)
    setDirCheck({
      dir,
      installed: result.installed,
      reason: result.reason || '',
      version: result.version || '',
    })
    setPending('')
    if (result.installed) {
      const saved = await props.onSave()
      if (!saved) showToast('目录能用，但保存配置失败', true)
      props.onRefresh()
    }
  }

  /**
   * 第 1 步点「启动 SnowLuma」：先把目录写进配置，保存失败就停下，再后台拉起进程。
   * @returns 无。
   */
  const doStart = async (): Promise<void> => {
    if (!consented) {
      showToast('先勾选并同意上面的协议', true)
      return
    }
    setPending('start')
    const saved = await props.onSave()
    if (!saved) {
      setPending('')
      showToast('保存配置失败，先停在这一步', true)
      return
    }
    const result = await props.onStartSnowLuma()
    props.onRefresh()
    setPending('')
    showToast(result.message, !result.ok)
  }

  /**
   * 显示 / 收起控制台密码（密码由插件自动生成，用户不用记）。
   * @returns 无。
   */
  const togglePassword = async (): Promise<void> => {
    if (password) {
      setPassword('')
      return
    }
    setPending('password')
    const value = await props.onReadPassword()
    setPending('')
    if (!value) {
      showToast('还没生成密码：先把 SnowLuma 启动起来', true)
      return
    }
    setPassword(value)
  }

  /**
   * 复制控制台密码到剪贴板。
   * @returns 无。
   */
  const copyPassword = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(password)
      showToast('密码已复制')
    } catch {
      showToast('复制失败，请手动选中密码', true)
    }
  }

  /**
   * 用户勾选协议复选框：立刻记到本地，下一步才放行。
   * @returns 无。
   */
  const doConsent = (): void => {
    setAgreed(true)
    setConsented(true)
    rememberConsent(getConsentStorage())
    showToast('已记录协议')
  }

  /**
   * 刷新 QQ 进程列表（只读，不注入）。
   * @returns 无。
   */
  const doListProcesses = async (): Promise<void> => {
    setPending('processes')
    const result = await props.onListProcesses()
    setPending('')
    setProcesses(result.list ?? [])
    setProcessNote(result.message || '')
    if (!result.ok && result.message) showToast(result.message, true)
  }

  /**
   * 点某一行的「设为助理号并注入」：存号 + 只注入这个进程，然后刷新列表。
   * @param proc 用户点的那一行。
   * @returns 无。
   */
  const doInject = async (proc: SnowLumaProcess): Promise<void> => {
    if (!isKnownQQ(proc.uin)) {
      showToast('这个进程认不出登录的号，先登录助理号并刷新列表', true)
      return
    }
    setPending('attach')
    const result = await props.onAttachProcess(proc.pid, proc.uin)
    const list = await props.onListProcesses()
    setProcesses(list.list ?? [])
    setProcessNote(list.message || '')
    props.onRefresh()
    setPending('')
    showToast(result.message, !result.ok)
  }

  /**
   * 点某一行的「取消接入」：撤销这个进程的注入，并清空当前的助理号。
   * @param proc 用户点的那一行。
   * @returns 无。
   */
  const doCancelInject = async (proc: SnowLumaProcess): Promise<void> => {
    setPending('attach')
    const result = await props.onUnload(proc.pid)
    const list = await props.onListProcesses()
    setProcesses(list.list ?? [])
    setProcessNote(list.message || '')
    props.onRefresh()
    setPending('')
    showToast(result.message, !result.ok)
  }

  /**
   * 最后一步发现助理号填成了管理员号：撤销注入，清空助理号并回第 2 步重选。
   * @returns 无。
   */
  const doRollback = async (): Promise<void> => {
    setPending('save')
    const result = await props.onUnload()
    props.onRefresh()
    setPending('')
    if (!result.ok) {
      showToast(result.message, true)
      return
    }
    autoLoaded.current = false
    setProcesses(null)
    setProcessNote('')
    showToast('已撤销注入，重新选择助理号')
    go(1)
  }

  /**
   * 最后一步的自测消息：让机器人号给管理员发一条，结果用底部提示反馈。
   * @returns 无。
   */
  const doTestSend = async (): Promise<void> => {
    if (!qqCheck.ok) {
      showToast(qqCheck.same ? '管理员号和助理号不能相同' : '管理员号要 5~11 位纯数字', true)
      return
    }
    setPending('test')
    const result = await props.onTestSend()
    setPending('')
    setTestOk(result.ok)
    showToast(result.message || (result.ok ? '自测消息已发出' : '自测消息没发出去'), !result.ok)
  }

  /**
   * 点「下一步」：目录检查和启动前都已经保存过配置，这里只推进步骤。
   * @returns 无。
   */
  const next = async (): Promise<void> => {
    go(step + 1)
    props.onRefresh()
  }

  /**
   * 点「完成」：先校验管理员号必填且与助理号不同，保存后清掉向导进度，切回面板。
   * @returns 无。
   */
  const finish = async (): Promise<void> => {
    if (!botQQ) {
      showToast('还没接入助理号：先回到第 2 步选一个 QQ 进程', true)
      return
    }
    if (!qqCheck.ok) {
      showToast(qqCheck.same ? '管理员号和助理号不能相同' : '管理员号要 5~11 位纯数字', true)
      return
    }
    setPending('save')
    const saved = await props.onSave()
    setPending('')
    if (!saved) {
      showToast('保存失败，稍后再试', true)
      return
    }
    try {
      localStorage.removeItem(STEP_KEY)
    } catch {
      // 清不掉也不影响这次进入面板
    }
    props.onFinish()
  }

  /**
   * 第 1 步内容：准备目录、同意协议并启动 SnowLuma。
   * @returns 下载 / 目录检查、协议勾选、启动按钮与密码。
   */
  const stepLaunch = (
    <>
      <p className="luma-wiz-lead">
        SnowLuma 是让插件可以收发 QQ 消息的第三方软件。它的协议不允许别的程序自动下载安装，所以要先手动下载。
      </p>
      <ol className="luma-wiz-list">
        <li className={downloaded || installed ? 'done' : ''}>
          <b>
            下载
            <HelpTip>
              下载 Windows x64 版本
              <br />
              比如 SnowLuma-v2.4.1-win-x64.zip
            </HelpTip>
          </b>

          <div className="luma-inline">
            <a
              className="luma-btn"
              href={downloadPage}
              target="_blank"
              rel="noreferrer"
              onClick={() => setDownloaded(true)}
            >
              跳转到 SnowLuma 下载页 ↗
            </a>
          </div>
        </li>
        <li className={installed ? 'done' : ''}>
          <b>
            填写 SnowLuma 目录
            <HelpTip>
              该目录路径建议纯英文，打开该目录里能直接看到 index.mjs
              <button type="button" className="luma-guide-thumb" onClick={() => setGuideOpen(true)}>
                <img src={guideImage} alt="SnowLuma 目录示例，根目录里能看到 index.mjs" />
              </button>
            </HelpTip>
          </b>
          <div className="luma-inline">
            <input
              className="luma-input luma-mono"
              placeholder="C:\luma\snowluma"
              value={props.draft.snowluma.dir}
              onChange={(event) => props.onDir(event.target.value)}
            />
            <button className="luma-btn" disabled={pending === 'check'} onClick={() => void doCheck()}>
              {pending === 'check' ? '检查中' : '检查'}
            </button>
          </div>
          <p className={`luma-wiz-note${dirHint ? ` ${dirHint.tone}` : ''}`}>{dirHint ? dirHint.text : '\u00A0'}</p>
        </li>
        <li className={consented ? 'done' : ''}>
          <b>
            同意协议
            <HelpTip>阅读并同意下面的协议后再启动</HelpTip>
          </b>
          <div className={`luma-wiz-consent${consented ? ' done' : ''}`}>
            <div className="luma-wiz-consent-text">
              <b>使用前请阅读</b>
              <ul>
                <li>SnowLuma 属于第三方 QQ 网关，使用非官方客户端存在账号被限制的风险，建议只用小号</li>
                <li>插件只给助理号注入，不会登录、操作你的大号</li>
                <li>协议与风险由你本人阅读并判断，勾选同意表示你已知悉</li>
              </ul>
            </div>
            {consented ? (
              <p className="luma-wiz-note ok">✓ 已同意</p>
            ) : (
              <div className="luma-inline">
                <label className="luma-check">
                  <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(event) => {
                      if (event.target.checked) doConsent()
                    }}
                  />
                  <span>我已阅读并同意上述说明</span>
                </label>
              </div>
            )}
          </div>
        </li>
        <li className={running ? 'done' : ''}>
          <b>启动</b>
          <div className="luma-inline">
            <button
              className="luma-btn primary"
              disabled={!canStartSnowLuma(installed, running, pending === 'start', consented)}
              onClick={() => void doStart()}
            >
              {running ? '已在运行' : pending === 'start' ? '正在启动' : '启动 SnowLuma'}
            </button>
            <button className="luma-btn" disabled={pending === 'password'} onClick={() => void togglePassword()}>
              {password ? '收起密码' : '显示密码'}
              <HelpTip>控制台密码由插件自动生成和保存，仅用于登录 SnowLuma 控制台（基本用不上）</HelpTip>
            </button>
            {password ? <span className="luma-mono">{password}</span> : null}
            {password ? (
              <button className="luma-btn" onClick={() => void copyPassword()}>
                复制
              </button>
            ) : null}
          </div>
        </li>
      </ol>
    </>
  )

  /**
   * 第 2 步内容：从 QQ 进程列表里选助理号并注入。
   * @returns 进程列表与每行的注入按钮。
   */
  const stepAttach = (
    <>
      <p className="luma-wiz-lead">
        登录一个「给助理使用」的 QQ 号（建议使用小号），点击刷新 QQ 进程，找到这个助理号再点击接入
      </p>
      <ol className="luma-wiz-list">
        <li className={processes && processes.length ? 'done' : ''}>
          <b>登录QQ</b>
          <p className="luma-wiz-lead luma-inline">在电脑上登录「给助理使用」的 QQ 号</p>

          {/* {processNote ? <p className="luma-wiz-note">{processNote}</p> : null} */}
        </li>
        <li className={verified && processes && processes.length ? 'done' : ''}>
          <b>
            接入SnowLuma
            <HelpTip>
              接入后 SnowLuma 可以收到这个 QQ 号的所有消息并且操作部分功能（首次使用默认只有和管理员私聊的功能）
            </HelpTip>
          </b>
          {/* {attach?.at ? (
            <p
              className={`luma-wiz-note${attach.ok ? ' ok' : ' err'}`}
            >{`${formatClock(attach.at)} ${attach.message}`}</p>
          ) : null} */}
          <div className="luma-inline">
            <button
              className="luma-btn primary"
              disabled={!running || pending === 'processes' || pending === 'attach'}
              onClick={() => void doListProcesses()}
            >
              {pending === 'processes' ? '正在读取' : processes ? '刷新 QQ 进程' : '查看 QQ 进程'}
            </button>
          </div>
          {processes && processes.length ? (
            <ul className="luma-processes luma-mono">
              {processes.map((item) => {
                const line = describeProcess(item, botQQ)
                const known = isKnownQQ(item.uin)
                const busy = pending === 'attach' || pending === 'processes'
                return (
                  <li key={item.pid} className={`luma-proc-row${line.bot ? ' bot' : ''}`}>
                    <span className="luma-proc-text">{line.text}</span>
                    {item.injected ? (
                      <button
                        className="luma-btn"
                        disabled={!running || busy}
                        onClick={() => void doCancelInject(item)}
                      >
                        {busy ? '处理中' : '取消接入'}
                      </button>
                    ) : known ? (
                      <button
                        className="luma-btn"
                        disabled={!canInjectProcess(item, running, busy)}
                        onClick={() => void doInject(item)}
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
      </ol>
    </>
  )

  /**
   * 第 3 步内容：填写管理员号、自测并在相同时撤销。
   * @returns 管理员号输入、配置小结与自测按钮。
   */
  const stepDone = (
    <>
      <p className="luma-wiz-lead">填管理员的 QQ 号，助手只会听从这个号的指令</p>
      <ol className="luma-wiz-list">
        <li className={qqCheck.ok ? 'done' : ''}>
          <b>
            管理员QQ号
            <HelpTip>必须和助理号不同。管理员号是唯一能指挥助手的人。</HelpTip>
          </b>
          <div className="luma-inline">
            <input
              className="luma-input luma-mono"
              aria-label="管理员 QQ 号"
              inputMode="numeric"
              maxLength={11}
              placeholder="你的大号"
              value={props.draft.userQQ}
              onChange={(event) => {
                setTestOk(false)
                props.onOwnerQQ(event.target.value.replace(/\D/g, ''))
              }}
            />
          </div>
          {!botQQ ? <p className="luma-wiz-note err">还没接入助理号：先回到第 2 步选一个 QQ 进程。</p> : null}
          {ownerQQ && !qqCheck.ownerOk ? <p className="luma-wiz-note err">管理员号要 5~11 位纯数字。</p> : null}
          {qqCheck.same ? (
            <Alert tone="warn">管理员号和助理号不能是同一个。请撤销注入后回第 2 步重选助理号。</Alert>
          ) : null}
        </li>
        <li className={testOk ? 'done' : ''}>
          <b>自测</b>
          <p className="luma-inline">用助理号给管理员号发一条消息，确认消息能正常收到</p>
          <dl className="luma-rows">
            <dt>助理号</dt>
            <dd>{botQQ || '—'}</dd>
            <dt>管理员号</dt>
            <dd>{ownerQQ || '—'}</dd>
          </dl>
          <div className="luma-inline" style={{ marginTop: 12 }}>
            <button
              className="luma-btn primary"
              disabled={pending === 'test' || !qqCheck.ok}
              onClick={() => void doTestSend()}
            >
              {pending === 'test' ? '正在发送' : '发送'}
            </button>
            {qqCheck.same ? (
              <button className="luma-btn" disabled={pending === 'save'} onClick={() => void doRollback()}>
                撤销助理号注入，回到第 2 步
              </button>
            ) : null}
          </div>
        </li>
      </ol>
    </>
  )

  // 进入第 2 步且 SnowLuma 在运行时，自动读一次进程列表
  React.useEffect(() => {
    if (step !== 1) {
      autoLoaded.current = false
      return
    }
    if (!running || autoLoaded.current) return
    autoLoaded.current = true
    void doListProcesses()
  }, [step, running])

  return (
    <div className="luma-card">
      <div className="luma-wiz-head">
        <h2>设置向导</h2>
        {verified ? (
          <div className="luma-wiz-note ok" style={{ marginLeft: 'auto' }}>
            <button className="luma-btn" onClick={() => props.onFinish()}>
              <BackGlyph />
              返回
            </button>
          </div>
        ) : null}
      </div>

      <div className="luma-wiz-bar">
        {STEPS.map((title, index) => (
          <button
            key={title}
            type="button"
            className={`luma-wiz-seg${index < step ? ' done' : ''}${index === step ? ' on' : ''}`}
            disabled={index > step}
            aria-current={index === step ? 'step' : undefined}
            onClick={() => {
              if (index <= step) go(index)
            }}
          >
            <span className="luma-wiz-num">{index < step ? '✓' : index + 1}</span>
            <span className="luma-wiz-name">{title}</span>
          </button>
        ))}
      </div>

      {/* 三步同时挂载并叠放在同一网格单元，隐藏步只去掉可见性，容器高度取最高的那一步。 */}
      <div className="luma-wiz-body">
        {[stepLaunch, stepAttach, stepDone].map((content, index) => (
          <div key={STEPS[index]} className="luma-wiz-step" aria-hidden={index !== step}>
            {content}
          </div>
        ))}
      </div>

      <div className="luma-wiz-foot">
        {step > 0 ? (
          <button className="luma-btn" onClick={() => go(step - 1)}>
            上一步
          </button>
        ) : null}
        <span className="luma-wiz-spacer" />
        {step < STEPS.length - 1 ? (
          <button className="luma-btn primary" disabled={!canNext || pending === 'save'} onClick={() => void next()}>
            {pending === 'save' ? '保存中' : '下一步'}
          </button>
        ) : (
          <button
            className="luma-btn primary"
            disabled={pending === 'save' || !qqCheck.ok || !botQQ}
            onClick={() => void finish()}
          >
            {pending === 'save' ? '保存中' : '完成，让 Luma 上线'}
          </button>
        )}
      </div>

      {toast ? (
        <div className={`luma-toast${toast.err ? ' err' : ''}`} role="status">
          {toast.text}
        </div>
      ) : null}

      {/* 指引图放大层：点任意位置或按 Esc 关闭。 */}
      {guideOpen ? (
        <div
          className="luma-guide-viewer"
          role="dialog"
          aria-modal="true"
          aria-label="SnowLuma 目录示例"
          tabIndex={-1}
          autoFocus
          onClick={() => setGuideOpen(false)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setGuideOpen(false)
          }}
        >
          <img src={guideImage} alt="SnowLuma 目录示例，根目录里能看到 index.mjs" />
        </div>
      ) : null}
    </div>
  )
}
