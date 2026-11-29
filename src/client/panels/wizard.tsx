// Luma · 「设置向导」模块页：四步走完首次配置。
// 这一层只排布界面与交互（步骤推进、输入校验、进度记忆），
// 配置与宿主动作都由 page.tsx 通过 props 提供，不在这里直接发请求。

import * as React from 'react'

import type { ConfigDraft, SnowLumaProcess, StatusPayload } from '../api'
import { DOWNLOAD_PAGE, checkSnowLumaDir } from '../api'
import { Alert, BackGlyph, NumberInput } from '../ui'
import { HelpTip } from '../components/help-tip'
import { PasswordActions } from '../components/password-actions'
import { AttachItems, SnowLumaDirItems } from '../components/snowluma-setup'
import { ToastView, useToast } from '../components/toast'
import { checkQQ } from '../utils/wizard-validate'
import type { GatewayDirCheck } from '../utils/wizard-gateway'
import { describeGatewayCheck, isGatewayInstalled } from '../utils/wizard-gateway'
import { canLeaveLaunchStep, canStartSnowLuma } from '../utils/wizard-start'
import { isKnownQQ } from '../utils/wizard-attach'

/** 三个步骤的标题，顺序就是向导的推进顺序。 */
const STEPS = ['启动 SnowLuma', '接入助手 QQ 号', '完成'] as const

/** 当前步骤存在这里：刷新页面后回到同一步。 */
export const WIZARD_STEP_KEY = 'luma.wizard.step.v3'

/** 正在进行的操作：用来禁用按钮并显示进行中的文字。 */
type Pending = '' | 'save' | 'check' | 'start' | 'attach' | 'processes' | 'test'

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
    const value = Number(localStorage.getItem(WIZARD_STEP_KEY))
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
  /** 进程列表；null = 还没读过。 */
  const [processes, setProcesses] = React.useState<SnowLumaProcess[] | null>(null)
  /** 进程列表旁边的一句话（出错原因 / 空列表提示）。 */
  const [processNote, setProcessNote] = React.useState('')
  /** 输入框目录的即时检查结果。 */
  const [dirCheck, setDirCheck] = React.useState<GatewayDirCheck | null>(null)
  /** 指引图放大层：打开时存要放大的图片地址，关闭为 null。 */
  const [guideOpen, setGuideOpen] = React.useState<string | null>(null)
  /** 自测消息是否发送成功：成功后把「自测」这一步标为完成。 */
  const [testOk, setTestOk] = React.useState(false)
  /** 是否点过「发送」自测：尝试过就解锁「完成」，不要求成功。 */
  const [testTried, setTestTried] = React.useState(false)
  const [pending, setPending] = React.useState<Pending>('')
  const { toast, showToast, dismissToast } = useToast()
  /** 进入第 2 步时只自动读一次进程列表，避免每次渲染都请求。 */
  const autoLoaded = React.useRef(false)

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
  const webuiUrl = sl?.webui.url.replace('127.0.0.1', 'localhost').replace(/\/$/, '') || 'http://localhost:5099'
  const attach = sl?.attach
  /** 助理号是否已接入并核对通过（内核还没暴露 onebot 状态，先用最近一次接入结论）。 */
  const verified = attach?.ok === true
  const downloadPage = props.status?.downloadPage || DOWNLOAD_PAGE

  /** 第 1 步点「下一步」时向控制台核对是否能读取 QQ 进程。 */
  const checkingConsole = step === 0 && pending === 'processes'
  const canNext = step === 0 ? canLeaveLaunchStep(installed, running) && !pending : verified

  /**
   * 跳到某一步并记进 localStorage（只允许往回跳，往前只能走「下一步」）。
   * @param next 目标步骤下标。
   * @returns 无。
   */
  const go = (next: number): void => {
    const value = Math.max(0, Math.min(STEPS.length - 1, next))
    setStep(value)
    try {
      localStorage.setItem(WIZARD_STEP_KEY, String(value))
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
   * 刷新 QQ 进程列表（只读，不注入）。
   * @returns 控制台是否成功返回列表。
   */
  const doListProcesses = async (): Promise<boolean> => {
    setPending('processes')
    const result = await props.onListProcesses()
    setPending('')
    setProcesses(result.list ?? [])
    setProcessNote(result.message || '')
    if (!result.ok && result.message) showToast(result.message, true)
    return result.ok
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
    // 换了助理号，之前那次自测就不算数了，需要重新发送
    setTestOk(false)
    setTestTried(false)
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
    // 撤销助理号后自测结果也失效
    setTestOk(false)
    setTestTried(false)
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
    // 只要尝试过自测就允许完成，发送失败不拦着用户进面板
    setTestTried(true)
    showToast(result.message || (result.ok ? '自测消息已发出' : '自测消息没发出去'), !result.ok)
  }

  /**
   * 点「下一步」：先确认控制台可用，再带着进程列表进入第 2 步。
   * @returns 无。
   */
  const next = async (): Promise<void> => {
    if (step === 0) {
      if (!(await doListProcesses())) return
      autoLoaded.current = true
    }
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
      localStorage.removeItem(WIZARD_STEP_KEY)
    } catch {
      // 清不掉也不影响这次进入面板
    }
    props.onFinish()
  }

  /**
   * 第 1 步内容：准备目录、启动 SnowLuma，再到控制台确认协议。
   */
  const stepLaunch = (
    <>
      <p className="luma-wiz-lead">
        SnowLuma 是让插件可以收发 QQ 消息的第三方软件。它的协议不允许别的程序自动下载安装，所以要先手动下载。
      </p>
      <ol className="luma-wiz-list">
        <SnowLumaDirItems
          dir={props.draft.snowluma.dir}
          installed={installed}
          dirHint={dirHint}
          checking={pending === 'check'}
          onDir={props.onDir}
          onCheck={() => void doCheck()}
          onOpenGuide={setGuideOpen}
          downloadPage={downloadPage}
        />
        <li className={running ? 'done' : ''}>
          <b>启动 SnowLuma </b>
          <div className="luma-inline">
            <button
              className="luma-btn primary"
              disabled={!canStartSnowLuma(installed, running, pending !== '')}
              onClick={() => void doStart()}
            >
              {running ? '已在运行' : pending === 'start' ? '正在启动' : '启动 SnowLuma'}
            </button>
          </div>
        </li>
        <li>
          <b>阅读并同意协议</b>
          {running ? (
            <>
              <p className="luma-wiz-note">
                点「显示密码」，打开 SnowLuma 控制台粘贴密码登录。
                <br />
                阅读并同意《用户协议》和《隐私政策》后就可以回到这里点「下一步」。
              </p>
              <div className="luma-inline">
                <PasswordActions onRead={props.onReadPassword} notify={showToast} showTip={true} />
                <a className="luma-btn" href={webuiUrl} target="_blank" rel="noreferrer">
                  打开 SnowLuma 控制台 ↗
                </a>
              </div>
            </>
          ) : (
            <p className="luma-wiz-note">启动 SnowLuma 后，在它的控制台阅读并同意协议。</p>
          )}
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
        <AttachItems
          running={running}
          botQQ={botQQ}
          processes={processes}
          listing={pending === 'processes'}
          attaching={pending === 'attach'}
          verified={verified}
          onList={() => void doListProcesses()}
          onInject={(proc) => void doInject(proc)}
          onCancel={(proc) => void doCancelInject(proc)}
        />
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
            <HelpTip>必须和助理号不同，管理员号是唯一能指挥助手的人</HelpTip>
          </b>
          <div className="luma-inline">
            <NumberInput
              ariaLabel="管理员 QQ 号"
              placeholder="你的大号"
              value={props.draft.userQQ}
              onChange={(value) => {
                // 管理员号改了，之前那次自测就不算数了
                setTestOk(false)
                setTestTried(false)
                props.onOwnerQQ(value)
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
            <dt>助手号</dt>
            <dd>
              <NumberInput readOnly value={botQQ} placeholder="—" />
            </dd>
            <dt>管理员号</dt>
            <dd>
              <NumberInput readOnly value={ownerQQ} placeholder="—" />
            </dd>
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
        <h2>连接向导</h2>
        {verified && qqCheck.ok ? (
          <div className="luma-wiz-note ok" style={{ marginLeft: 'auto' }}>
            {/* 返回等同于完成：先落盘，否则未保存的配置会让导航把用户拦在向导里。 */}
            <button className="luma-btn" onClick={() => void finish()}>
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
            {checkingConsole ? '正在检查控制台' : pending === 'save' ? '保存中' : '下一步'}
          </button>
        ) : (
          <button
            className="luma-btn primary"
            disabled={pending === 'save' || !qqCheck.ok || !botQQ || !testTried}
            onClick={() => void finish()}
          >
            {pending === 'save' ? '保存中' : '完成'}
          </button>
        )}
      </div>

      <ToastView toast={toast} onDone={dismissToast} />

      {/* 指引图放大层：点任意位置或按 Esc 关闭。 */}
      {guideOpen ? (
        <div
          className="luma-guide-viewer"
          role="dialog"
          aria-modal="true"
          aria-label="SnowLuma 目录示例"
          tabIndex={-1}
          autoFocus
          onClick={() => setGuideOpen(null)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setGuideOpen(null)
          }}
        >
          <img src={guideOpen} alt="SnowLuma 指引图" />
        </div>
      ) : null}
    </div>
  )
}
