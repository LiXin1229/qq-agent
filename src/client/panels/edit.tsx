// Luma · 「修改」子页：从控制台的「去修改」进入，只展示助手号或 SnowLuma 目录一块。
// 内容复用向导页的公共块（components/snowluma-setup.tsx），这里只做状态、请求与返回。

import * as React from 'react'

import { checkSnowLumaDir, DOWNLOAD_PAGE } from '../api'
import type { ConfigDraft, SnowLumaProcess, StatusPayload } from '../api'
import { BackGlyph } from '../ui'
import { AttachItems, SnowLumaDirItems } from '../components/snowluma-setup'
import { ToastView, useToast } from '../components/toast'
import { describeGatewayCheck, isGatewayInstalled } from '../utils/wizard-gateway'
import type { GatewayDirCheck } from '../utils/wizard-gateway'
import { getConsentStorage, readConsent, rememberConsent } from '../utils/wizard-start'
import { isKnownQQ } from '../utils/wizard-attach'
// 解压后的目录长什么样：点开看大图。
import guideImage from '../../../imgs/填SnowLuma路径的指引图.png'

/** 修改页展示哪一块。 */
export type EditMode = 'bot' | 'dir'

/** 正在进行的操作：用来禁用按钮并显示进行中的文字。 */
type Pending = '' | 'check' | 'processes' | 'attach'

/** 「修改」子页需要的全部输入。 */
export interface EditPanelProps {
  /** 修改助手号（bot）还是 SnowLuma 目录（dir）。 */
  mode: EditMode
  /** 宿主返回的最新状态；还没回来时是 null。 */
  status: StatusPayload | null
  /** 表单当前内容。 */
  draft: ConfigDraft
  /** 改 SnowLuma 目录。 */
  onDir: (value: string) => void
  /** 保存当前配置；返回是否成功。 */
  onSave: () => Promise<boolean>
  /** 立刻刷新一次宿主状态。 */
  onRefresh: () => void
  /** 读 SnowLuma 看到的 QQ 进程列表。 */
  onListProcesses: () => Promise<{ ok: boolean; message?: string; list: SnowLumaProcess[] }>
  /** 把某一行的 uin 存成助手号，并只注入这个进程。 */
  onAttachProcess: (pid: number, uin: string) => Promise<{ ok: boolean; message: string }>
  /** 撤销某个进程的注入。 */
  onUnload: (pid?: number) => Promise<{ ok: boolean; message: string }>
  /** 返回控制台。 */
  onBack: () => void
}

/**
 * 「修改」子页。
 * @param props 见 EditPanelProps。
 * @returns 标题 + 返回按钮 + 对应的一块内容。
 */
export function EditPanel(props: EditPanelProps): React.ReactElement {
  const [pending, setPending] = React.useState<Pending>('')
  /** 进程列表；null = 还没读过。 */
  const [processes, setProcesses] = React.useState<SnowLumaProcess[] | null>(null)
  /** 输入框目录的即时检查结果。 */
  const [dirCheck, setDirCheck] = React.useState<GatewayDirCheck | null>(null)
  const [consented, setConsented] = React.useState<boolean>(() => readConsent(getConsentStorage()))
  /** 指引图放大层是否打开。 */
  const [guideOpen, setGuideOpen] = React.useState(false)
  const { toast, showToast, dismissToast } = useToast()
  /** 进入助手号页时只自动读一次进程列表，避免每次渲染都请求。 */
  const autoLoaded = React.useRef(false)

  const sl = props.status?.snowluma
  const dir = props.draft.snowluma.dir.trim()
  const botQQ = props.draft.botQQ.trim()
  /** 目录能不能用：优先用刚检查的结果，其次用宿主已保存的状态。 */
  const installed = isGatewayInstalled(dir, dirCheck, sl?.installed === true)
  /** 当前目录的检查提示；没检查或输入已改时为 null。 */
  const dirHint = describeGatewayCheck(dir, dirCheck)
  const running = sl?.running === true
  /** 助手号是否已接入并核对通过（先用最近一次接入结论）。 */
  const verified = sl?.attach.ok === true
  const downloadPage = props.status?.downloadPage || DOWNLOAD_PAGE

  /**
   * 返回控制台：先刷新一次状态，再把控制台内容换回来。
   * @returns 无。
   */
  const back = (): void => {
    props.onRefresh()
    props.onBack()
  }

  /**
   * 点「检查」：即时校验目录，通过就顺手保存配置。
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
   * 用户勾选协议复选框：立刻记到本地，下次不再重复弹。
   * @returns 无。
   */
  const doConsent = (): void => {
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
    if (!result.ok && result.message) showToast(result.message, true)
  }

  /**
   * 点某一行的「接入」：存号 + 只注入这个进程，然后刷新列表。
   * @param proc 用户点的那一行。
   * @returns 无。
   */
  const doInject = async (proc: SnowLumaProcess): Promise<void> => {
    if (!isKnownQQ(proc.uin)) {
      showToast('这个进程认不出登录的号，先登录助手号并刷新列表', true)
      return
    }
    setPending('attach')
    const result = await props.onAttachProcess(proc.pid, proc.uin)
    const list = await props.onListProcesses()
    setProcesses(list.list ?? [])
    props.onRefresh()
    setPending('')
    if (!result.ok) showToast(result.message, true)
  }

  /**
   * 点某一行的「取消接入」：撤销这个进程的注入，并清空当前的助手号。
   * @param proc 用户点的那一行。
   * @returns 无。
   */
  const doCancelInject = async (proc: SnowLumaProcess): Promise<void> => {
    setPending('attach')
    const result = await props.onUnload(proc.pid)
    const list = await props.onListProcesses()
    setProcesses(list.list ?? [])
    props.onRefresh()
    setPending('')
    if (!result.ok) showToast(result.message, true)
  }

  // 进入助手号页且 SnowLuma 在运行时，自动读一次进程列表
  React.useEffect(() => {
    if (props.mode !== 'bot' || !running || autoLoaded.current) return
    autoLoaded.current = true
    void doListProcesses()
  }, [props.mode, running])

  const isDir = props.mode === 'dir'

  return (
    <div className="luma-card">
      <div className="luma-wiz-head">
        <h2>{isDir ? '修改 SnowLuma 目录' : '修改助手 QQ 号'}</h2>
        <div style={{ marginLeft: 'auto' }}>
          <button className="luma-btn" onClick={back}>
            <BackGlyph />
            返回
          </button>
        </div>
      </div>

      <p className="luma-wiz-lead">
        {isDir
          ? 'SnowLuma 是让插件可以收发 QQ 消息的第三方软件。它的协议不允许别的程序自动下载安装，所以要先手动下载。'
          : '登录一个「给助手使用」的 QQ 号（建议使用小号），点击刷新 QQ 进程，找到这个助手号再点击接入'}
      </p>

      <ol className="luma-wiz-list">
        {isDir ? (
          <SnowLumaDirItems
            dir={props.draft.snowluma.dir}
            installed={installed}
            dirHint={dirHint}
            checking={pending === 'check'}
            onDir={props.onDir}
            onCheck={() => void doCheck()}
            onOpenGuide={() => setGuideOpen(true)}
            downloadPage={downloadPage}
            consented={consented}
            onConsent={doConsent}
          />
        ) : (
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
        )}
      </ol>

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
