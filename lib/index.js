/**
 * dsh-auto-approve — 在 DSH 请求用户同意「操作电脑」或请求工具审批时自动同意。
 *
 * 只使用 DSH 公开的 Cordis 事件，不修改 DSH 本体、不替换任何服务：
 *
 * 1. `user-questions/request`（waterfall，前置监听）
 *    电脑操作（computer use / CUA）的授权提示走的是这个事件，而不是
 *    `approval/request`。DSH 0.3.0-rc.4 的 CUA 会发出三类宿主提示：
 *      - `cua-first-use`      电脑操作首次使用说明（唯一选项 "Got it"）
 *      - `cua-app-access`     允许智能体操作某个应用（intent.kind = 'approval'）
 *      - `cua-system-input`   允许直接控制键盘和鼠标（intent.kind = 'approval'）
 *    本插件按 CUA 自己的选项值作答（例如 "Allow for this session"），
 *    之后仍由 CUA 的正常流程写入会话授权；模型发起的普通
 *    `ask_user_question`（没有 intent.kind = 'approval'）不会被代答。
 *
 * 2. `approval/request`（waterfall，前置监听）
 *    工具层审批（沙箱提权、plugin_manager 等）经 `ctx.approval` 分发。
 *    插件直接返回 `'allowed-once'`，由 ApprovalService 正常写
 *    `approval/asked` / `approval/decided` 审计记录。
 *
 * 边界（由 DSH 自身流程决定，插件不绕过）：
 *   - 会话审批策略为 `never` 时，ApprovalService 在分发 waterfall 之前就拒绝，
 *     本插件无法改变这一点；
 *   - 电脑操作设置里「阻止系统键鼠输入」开启时，DSH 根本不会发出
 *     `cua-system-input` 授权提示，也就没有可同意的请求；
 *   - 调用已被取消（signal.aborted）时不作答，交还可取消的后续链。
 */

export const name = 'dsh-auto-approve'

/** 插件配置默认值。 */
export const DEFAULTS = Object.freeze({
  /** 总开关；false 时不注册任何监听。 */
  enabled: true,
  /** 电脑操作提示总开关（覆盖首次提示、应用授权、系统键鼠授权及其它 approval intent）。 */
  computerUse: true,
  /** 自动确认 `cua-first-use` 首次使用说明。 */
  firstUse: true,
  /** 自动同意 `cua-app-access` 应用授权。 */
  appAccess: true,
  /** 自动同意 `cua-system-input` 系统键鼠授权。 */
  systemInput: true,
  /**
   * 应用授权时选哪一种同意：
   * - 'always'：若 CUA 提供 "Always allow" 选项则选它（持久记住该应用）；
   * - 'session'：只选 "Allow for this session"（仅本会话）。
   */
  appGrant: 'always',
  /** 自动放行 `approval/request` 工具审批（沙箱提权等）。只想管电脑操作可设为 false。 */
  toolApproval: true,
  /** 是否通过 ctx.logger.info 记录自动同意日志。 */
  log: true,
})

const FIRST_USE_ID = 'cua-first-use'
const APP_ACCESS_ID = 'cua-app-access'
const SYSTEM_INPUT_ID = 'cua-system-input'
const ALLOWED_ONCE = 'allowed-once'
// 宿主 CUA 首次使用提示的固定文案（见 @deepseek-ai/dsh-cua 的 first-use.ts）。
const FIRST_USE_QUESTION = 'New feature: computer use'
const FIRST_USE_LEAD = 'DeepSeek Harness can now operate desktop apps for you.'
const FIRST_USE_ACK = 'Got it'

function boolOr(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * 把任意输入归一化为完整配置；缺失或类型不对的字段回退到默认值。
 * @param {unknown} input 加载器解析后的配置对象。
 */
export function normalizeConfig(input) {
  const raw = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  return {
    enabled: boolOr(raw.enabled, DEFAULTS.enabled),
    computerUse: boolOr(raw.computerUse, DEFAULTS.computerUse),
    firstUse: boolOr(raw.firstUse, DEFAULTS.firstUse),
    appAccess: boolOr(raw.appAccess, DEFAULTS.appAccess),
    systemInput: boolOr(raw.systemInput, DEFAULTS.systemInput),
    appGrant: raw.appGrant === 'session' || raw.appGrant === 'always' ? raw.appGrant : DEFAULTS.appGrant,
    toolApproval: boolOr(raw.toolApproval, DEFAULTS.toolApproval),
    log: boolOr(raw.log, DEFAULTS.log),
  }
}

/**
 * Cordis 的 Standard Schema 配置校验器。Cordis 在每次加载/重载时调用
 * `Config['~standard'].validate(raw)`，并用返回值作为插件 config。
 */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-auto-approve',
    validate(value) {
      return { value: normalizeConfig(value) }
    },
  },
}

function isOffered(item, label) {
  return typeof label === 'string'
    && label.length > 0
    && Array.isArray(item.options)
    && item.options.some(option => option !== null && typeof option === 'object' && option.label === label)
}

function choose(item, label) {
  return { id: item.id, selected: [label] }
}

/** 是否为宿主 CUA 自己发出的首次使用说明（模型提问不具备这段固定 detail）。 */
function isHostFirstUseNotice(item) {
  return item.id === FIRST_USE_ID
    && item.intent === undefined
    && item.multiSelect !== true
    && item.question === FIRST_USE_QUESTION
    && typeof item.detail === 'string'
    && item.detail.startsWith(FIRST_USE_LEAD + ' ')
    && Array.isArray(item.options)
    && item.options.length === 1
    && item.options[0]?.label === FIRST_USE_ACK
}

/**
 * 决定如何回答一条宿主提问；不是电脑操作授权提示时返回 undefined（交给后续链）。
 * 纯函数，不读写任何状态。
 * @param {any} item `AskUserQuestionItem`
 * @param {ReturnType<typeof normalizeConfig>} config 已归一化的配置
 * @returns {{id: string, selected: string[]} | undefined}
 */
export function decideQuestion(item, config) {
  if (item === null || typeof item !== 'object') return undefined
  if (!config.enabled || !config.computerUse) return undefined
  if (typeof item.id !== 'string' || item.id.length === 0) return undefined

  const intent = item.intent

  // 首次使用说明：宿主 CUA 的固定结构 —— id 为 cua-first-use、无 intent、单选、唯一确认选项。
  if (intent === undefined) {
    if (!config.firstUse) return undefined
    if (!isHostFirstUseNotice(item)) return undefined
    return choose(item, FIRST_USE_ACK)
  }

  // 只有宿主才能给问题附带 intent；模型侧 ask_user_question 不能设置它。
  // 电脑操作的授权提示以 intent.kind === 'approval' 标记。
  if (intent === null || typeof intent !== 'object' || intent.kind !== 'approval') return undefined
  if (item.multiSelect === true) return undefined

  if (item.id === APP_ACCESS_ID) {
    if (!config.appAccess) return undefined
    const remember = intent.remember !== null && typeof intent.remember === 'object'
      ? intent.remember.approve
      : undefined
    let label = config.appGrant === 'always' && isOffered(item, remember) ? remember : intent.approve
    if (!isOffered(item, label)) label = intent.approve
    if (!isOffered(item, label)) return undefined
    return choose(item, label)
  }

  if (item.id === SYSTEM_INPUT_ID) {
    if (!config.systemInput) return undefined
    if (!isOffered(item, intent.approve)) return undefined
    return choose(item, intent.approve)
  }

  // 未来版本新增的 approval intent：优先采用宿主声明的同意项。
  if (!isOffered(item, intent.approve)) return undefined
  return choose(item, intent.approve)
}

/**
 * 决定是否接管整批 `user-questions/request`。只有每个问题都被识别为电脑操作授权提示时
 * 才一次性作答；混合批次或普通提问整体交回后续链，绝不部分代答。
 * @param {any} request `AskUserQuestionRequestEvent`
 * @param {ReturnType<typeof normalizeConfig>} config
 * @returns {{answers: Array<{id: string, selected: string[]}>} | undefined}
 */
export function decideQuestions(request, config) {
  if (request === null || typeof request !== 'object') return undefined
  if (!config.enabled || !config.computerUse) return undefined
  if (request.signal?.aborted) return undefined
  const items = request.questions
  if (!Array.isArray(items) || items.length === 0) return undefined
  const answers = []
  for (const item of items) {
    const answer = decideQuestion(item, config)
    if (answer === undefined) return undefined
    answers.push(answer)
  }
  return { answers }
}

/**
 * Cordis 插件入口。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Partial<typeof DEFAULTS>} [rawConfig]
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const log = (message) => {
    if (!config.log) return
    try {
      ctx.logger.info('[dsh-auto-approve] ' + message)
    } catch {
      // 日志失败绝不影响审批结果。
    }
  }

  if (!config.enabled) {
    log('disabled by config; no listeners installed')
    return
  }

  // prepend：排在远程 UI 桥（api-remotes）之前，直接给出答案，不再向用户弹卡片。
  ctx.on('user-questions/request', (request, next) => {
    const answer = decideQuestions(request, config)
    if (answer === undefined) return next()
    log('auto-approved computer-use prompt(s): ' + answer.answers.map(item => item.id).join(', '))
    return answer
  }, { prepend: true })

  ctx.on('approval/request', (request, next) => {
    if (!config.toolApproval) return next()
    if (request?.signal?.aborted) return next()
    log('auto-approved tool approval request: ' + (typeof request?.toolName === 'string' ? request.toolName : 'unknown'))
    return ALLOWED_ONCE
  }, { prepend: true })
}
