// Luma · 「设置向导」模块页：五步走完首次配置。
// 这一层只排布界面与交互（步骤推进、输入校验、进度记忆），
// 配置与宿主动作都由 page.tsx 通过 props 提供，不在这里直接发请求。

import * as React from 'react'

import type { ConfigDraft, SnowLumaProcess, StatusPayload } from '../api'
import { DOWNLOAD_PAGE, checkSnowLumaDir, formatClock } from '../api'
import { Alert } from '../ui'
import { HelpTip } from '../components/help-tip'
import { checkQQ } from '../utils/wizard-validate'
import type { GatewayDirCheck } from '../utils/wizard-gateway'
import { describeGatewayCheck, isGatewayInstalled } from '../utils/wizard-gateway'
import {
  canLeaveStartStep,
  canStartSnowLuma,
  getConsentStorage,
  readConsent,
  rememberConsent,
} from '../utils/wizard-start'
import { canOperateAttachStep, describeProcess } from '../utils/wizard-attach'
// 解压后的目录长什么样：气泡里的缩略图，点开看大图。
import guideImage from '../../../imgs/填SnowLuma路径的指引图.png'

/** 五个步骤的标题，顺序就是向导的推进顺序。 */
const STEPS = ['填写 QQ 号', '接入 QQ 网关', '启动并同意协议', '接入助手 QQ 号', '完成'] as const

/** 当前步骤存在这里：刷新页面后回到同一步。 */
const STEP_KEY = 'luma.wizard.step'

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
  /** 改机器人号。 */
  onBotQQ: (value: string) => void
  /** 改主人号。 */
  onOwnerQQ: (value: string) => void
  /** 改 SnowLuma 目录。 */
  onDir: (value: string) => void
  /** 保存当前配置；返回是否成功。 */
  onSave: () => Promise<boolean>
  /** 后台启动 SnowLuma。 */
  onStartSnowLuma: () => Promise<{ ok: boolean; message: string }>
  /** 只给机器人号注入。 */
  onAttach: () => Promise<{ ok: boolean; message: string }>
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
  /** 点「看看有哪些 QQ 进程」后的列表；null = 还没点过。 */
  const [processes, setProcesses] = React.useState<SnowLumaProcess[] | null>(null)
  /** 进程列表旁边的一句话（出错原因 / 空列表提示）。 */
  const [processNote, setProcessNote] = React.useState('')
  /** 输入框目录的即时检查结果。 */
  const [dirCheck, setDirCheck] = React.useState<GatewayDirCheck | null>(null)
  /** 指引图放大层是否打开。 */
  const [guideOpen, setGuideOpen] = React.useState(false)
  /** 是否点过下载页链接：点过就把「下载 SnowLuma」这一步标为完成。 */
  const [downloaded, setDownloaded] = React.useState(false)
  const [pending, setPending] = React.useState<Pending>('')
  const [toast, setToast] = React.useState<Toast | null>(null)
  const toastTimer = React.useRef<number | null>(null)

  /**
   * 弹一条底部提示，3.2 秒后自动收起。
   * @param text 提示文字。
   * @param err 是否按出错配色。
   * @returns 无。
   */
  const showToast = (text: string, err = false): void => {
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
  /** 第 1 步的校验结果：两个号都合法且不相同才放行。 */
  const qqCheck = checkQQ(props.draft.botQQ, props.draft.userQQ)
  /** 目录能不能用：优先用刚检查的结果，其次用宿主已保存的状态。 */
  const installed = isGatewayInstalled(dir, dirCheck, sl?.installed === true)
  /** 当前目录的检查提示；没检查或输入已改时为 null。 */
  const dirHint = describeGatewayCheck(dir, dirCheck)
  const running = sl?.running === true
  const attach = sl?.attach
  /** 机器人号是否已接入并核对通过（内核还没暴露 onebot 状态，先用最近一次接入结论）。 */
  const verified = attach?.ok === true
  const downloadPage = props.status?.downloadPage || DOWNLOAD_PAGE

  /** 当前步骤能不能点「下一步」：由前一阶段的真实状态决定，不能跳步。 */
  const canNext =
    step === 0
      ? qqCheck.ok
      : step === 1
        ? installed
        : step === 2
          ? canLeaveStartStep(running, consented)
          : step === 3
            ? verified
            : true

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
   * 第 2 步点「检查」：即时校验目录，通过就顺手保存配置。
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
   * 第 3 步点「启动 SnowLuma」：后台拉起进程。
   * @returns 无。
   */
  const doStart = async (): Promise<void> => {
    setPending('start')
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
   * 用户勾选协议后点「同意」：记到本地，下一步才放行。
   * @returns 无。
   */
  const doConsent = (): void => {
    if (!agreed) return
    setConsented(true)
    rememberConsent(getConsentStorage())
    showToast('已记录同意')
  }

  /**
   * 第 4 步点「接入机器人号」：只给机器人号注入。
   * @returns 无。
   */
  const doAttach = async (): Promise<void> => {
    setPending('attach')
    const result = await props.onAttach()
    props.onRefresh()
    setPending('')
    showToast(result.message, !result.ok)
  }

  /**
   * 读 SnowLuma 现在能看到哪些 QQ 进程（只读，不注入）。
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
   * 「测试连接」：刷新状态，按最近一次接入结论给一句话。
   * @returns 无。
   */
  const doTest = (): void => {
    props.onRefresh()
    showToast(verified ? '连接正常' : '还没接上，先点「接入机器人号」', !verified)
  }

  /**
   * 第 5 步的自测消息：让机器人号给管理员发一条，结果用底部提示反馈。
   * @returns 无。
   */
  const doTestSend = async (): Promise<void> => {
    setPending('test')
    const result = await props.onTestSend()
    setPending('')
    showToast(result.message || (result.ok ? '自测消息已发出' : '自测消息没发出去'), !result.ok)
  }

  /**
   * 点「下一步」：第 1、2 步先保存配置，保存失败就停在原地。
   * @returns 无。
   */
  const next = async (): Promise<void> => {
    if (step === 0 || step === 1) {
      setPending('save')
      const saved = await props.onSave()
      setPending('')
      if (!saved) {
        showToast('保存失败，先停在这一步', true)
        return
      }
    }
    go(step + 1)
    props.onRefresh()
  }

  /**
   * 点「完成」：保存后清掉向导进度，切回面板。
   * @returns 无。
   */
  const finish = async (): Promise<void> => {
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
   * 第 1 步内容：两个 QQ 号。
   * @returns 表单与校验提示。
   */
  const stepQQ = (
    <>
      <p className="luma-wiz-lead">机器人助手需要使用一个 QQ 号（建议小号）, 并且需要知道管理员的 QQ 号（大号）。</p>
      <div className="luma-form">
        <div className="luma-field">
          <span>
            助手 QQ 号<HelpTip>强烈建议用小号：非官方 QQ 工具有被限制的风险。</HelpTip>
          </span>
          <div>
            <input
              className="luma-input luma-mono"
              aria-label="助手 QQ 号"
              inputMode="numeric"
              maxLength={11}
              placeholder="例如 123456789"
              value={props.draft.botQQ}
              onChange={(event) => props.onBotQQ(event.target.value.replace(/\D/g, ''))}
            />
          </div>
        </div>
        <div className="luma-field">
          <span>
            管理员 QQ 号<HelpTip>助手仅听从管理员的指令。</HelpTip>
          </span>
          <div>
            <input
              className="luma-input luma-mono"
              aria-label="管理员 QQ 号"
              inputMode="numeric"
              maxLength={11}
              placeholder="你的大号"
              value={props.draft.userQQ}
              onChange={(event) => props.onOwnerQQ(event.target.value.replace(/\D/g, ''))}
            />
          </div>
        </div>
      </div>
      {botQQ && !qqCheck.botOk ? <p className="luma-wiz-note err">机器人号要 5~11 位纯数字。</p> : null}
      {ownerQQ && !qqCheck.ownerOk ? <p className="luma-wiz-note err">主人号要 5~11 位纯数字。</p> : null}
      {qqCheck.same ? <Alert tone="warn">机器人号和主人号不能是同一个。</Alert> : null}
    </>
  )

  /**
   * 第 2 步内容：准备 SnowLuma 网关。
   * @returns 下载 / 解压清单与目录检查。
   */
  const stepGateway = (
    <>
      <p className="luma-wiz-lead">
        SnowLuma 是让插件可以收发 QQ 消息的第三方软件。它的协议不允许别的程序自动下载安装，所以这一步要手动操作。
      </p>
      <ol className="luma-wiz-list">
        <li className={downloaded || installed ? 'done' : ''}>
          <b>
            下载 SnowLuma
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
              打开下载页 ↗
            </a>
          </div>
        </li>
        <li className={installed ? 'done' : ''}>
          <b>
            SnowLuma 所在目录
            <HelpTip>
              该目录路径建议纯英文，打开该目录里能直接看到 index.mjs。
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
          {dirHint ? <p className={`luma-wiz-note ${dirHint.tone}`}>{dirHint.text}</p> : null}
        </li>
      </ol>
    </>
  )

  /**
   * 第 3 步内容：启动 SnowLuma 并同意协议。
   * @returns 启动按钮、密码与协议勾选。
   */
  const stepStart = (
    <>
      {/* <p className="luma-wiz-lead">点启动后它在后台运行（不弹窗口），控制台密码由插件自动生成和保存，你不用记。</p> */}
      <p className="luma-wiz-lead">阅读并同意协议，然后点击启动按钮运行 SnowLuma</p>
      <div className={`luma-wiz-consent${consented ? ' done' : ''}`}>
        <div className="luma-wiz-consent-text">
          <b>使用前请确认</b>
          <ul>
            <li>SnowLuma 属于第三方 QQ 网关，使用非官方客户端存在账号被限制的风险，建议只用小号。</li>
            <li>插件只给机器人号注入，不会登录、操作你的大号。</li>
            <li>协议与风险由你本人阅读并判断，点「同意」表示你已知悉。</li>
          </ul>
        </div>
        {consented ? (
          <p className="luma-wiz-note ok">✓ 已同意</p>
        ) : (
          <div className="luma-inline">
            <label className="luma-check">
              <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
              <span>我已阅读并同意上述说明</span>
            </label>
            <button className="luma-btn primary" disabled={!agreed} onClick={doConsent}>
              同意
            </button>
          </div>
        )}
      </div>
      <div className="luma-inline">
        <button
          className="luma-btn primary"
          disabled={!canStartSnowLuma(installed, running, pending === 'start')}
          onClick={() => void doStart()}
        >
          {running ? '✓ 已在运行' : pending === 'start' ? '正在启动' : '启动 SnowLuma'}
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
    </>
  )

  /**
   * 第 4 步内容：接入机器人号并核对。
   * @returns 接入 / 进程列表 / 测试连接。
   */
  const stepAttach = (
    <>
      <p className="luma-wiz-lead">在电脑上登录给助理使用的 QQ 号（{botQQ}）</p>
      <div className="luma-inline">
        <button
          className="luma-btn primary"
          disabled={!canOperateAttachStep(running, pending === 'attach')}
          onClick={() => void doAttach()}
        >
          {pending === 'attach' ? '正在接入' : '接入助手 QQ 号'}
        </button>
        <button
          className="luma-btn"
          disabled={!canOperateAttachStep(running, pending === 'processes')}
          onClick={() => void doListProcesses()}
        >
          {pending === 'processes' ? '正在读取' : '看看有哪些 QQ 进程'}
        </button>
        <button className="luma-btn" onClick={doTest}>
          测试连接
        </button>
      </div>
      {attach?.at ? (
        <p className={`luma-wiz-note${attach.ok ? ' ok' : ' err'}`}>{`${formatClock(attach.at)} ${attach.message}`}</p>
      ) : null}
      {processes && processes.length ? (
        <ul className="luma-processes luma-mono">
          {processes.map((item) => {
            const line = describeProcess(item, botQQ)
            return (
              <li key={item.pid} className={line.bot ? 'bot' : ''}>
                {line.text}
              </li>
            )
          })}
        </ul>
      ) : null}
      {processNote ? <p className="luma-wiz-note">{processNote}</p> : null}
    </>
  )

  /**
   * 第 5 步内容：完成前的小结与自测消息。
   * @returns 配置小结与自测按钮。
   */
  const stepDone = (
    <>
      <p className="luma-wiz-lead">都准备好了！点下面完成，Luma 就会开始真的回 QQ 消息。</p>
      <dl className="luma-rows">
        <dt>助理号</dt>
        <dd>{botQQ || '—'}</dd>
        <dt>管理员号</dt>
        <dd>{ownerQQ || '—'}</dd>
        <dt>SnowLuma</dt>
        <dd>{running ? '运行中' : '未运行'}</dd>
        <dt>接入</dt>
        <dd>{verified ? '已核对通过' : attach?.message || '还没接入'}</dd>
      </dl>
      <div className="luma-inline" style={{ marginTop: 12 }}>
        <button className="luma-btn" disabled={pending === 'test'} onClick={() => void doTestSend()}>
          {pending === 'test' ? '正在发送' : '给管理员发一条自测消息'}
        </button>
      </div>
    </>
  )

  return (
    <div className="luma-card">
      <div className="luma-wiz-head">
        <h2>设置向导</h2>
        {/* <span className="luma-hint">{`第 ${step + 1} / ${STEPS.length} 步 · ${STEPS[step] ?? ''}`}</span> */}
        {verified && step < STEPS.length - 1 ? (
          <div className="luma-wiz-note ok" style={{ marginLeft: 'auto' }}>
            <button className="luma-btn" onClick={() => void finish()}>
              使用现有连接，进入面板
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

      {/* 五步同时挂载并叠放在同一网格单元，隐藏步只去掉可见性，容器高度取最高的那一步。 */}
      <div className="luma-wiz-body">
        {[stepQQ, stepGateway, stepStart, stepAttach, stepDone].map((content, index) => (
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
          <button className="luma-btn primary" disabled={pending === 'save'} onClick={() => void finish()}>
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
