const transientCodes = new Set([
  'RATE_LIMIT', 'RATE_LIMIT_EXCEEDED', 'TOO_MANY_REQUESTS', 'TIMEOUT',
  'REQUEST_TIMEOUT', 'ETIMEDOUT', 'TRANSPORT', 'ECONNRESET', 'ECONNREFUSED',
  'EPIPE', 'ENETUNREACH', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT',
  'SERVER', 'SERVER_ERROR', 'INTERNAL_SERVER_ERROR', 'SERVICE_UNAVAILABLE',
  'OVERLOADED', 'OVERLOADED_ERROR', 'PROVIDER_OVERLOADED', 'STREAM_CLOSED',
])

const permanentCode = /^(?:ABORTED|CANCELLED|CANCELED|AUTH|UNAUTHORIZED|FORBIDDEN|PAYMENT_REQUIRED|QUOTA|ACCOUNT_QUOTA|INSUFFICIENT_QUOTA|CONTEXT_WINDOW_EXCEEDED|INVALID(?:_.+)?|MISSING_CREDENTIAL|ACCOUNT_SIGN_IN_REQUIRED|ACCOUNT_TOKEN_INVALID|UNSUPPORTED(?:_.+)?|UNKNOWN_MODEL|CONTENT_REFUSED)$/
const permanentMessage = /\b(?:insufficient[\s_-]+(?:quota|balance|credits?|funds)|(?:quota|credits?|balance|budget)[\s_-]+(?:exceeded|exhausted|depleted)|out[\s_-]+of[\s_-]+(?:credits?|funds)|payment[\s_-]+required|invalid[\s_-]+(?:api[\s_-]*key|credentials?|parameters?|request)|authentication[\s_-]+(?:failed|error)|context[\s_-]+(?:length|window)[\s_-]+(?:exceeded|overflow)|maximum[\s_-]+context[\s_-]+length|(?:user|request)[\s_-]+cancel(?:led|ed)|aborted)\b|余额不足|额度耗尽|配额耗尽|配额不足|欠费|鉴权失败|身份验证失败|参数错误|上下文(?:长度|窗口)超限|用户取消|请求已取消/i
const transientMessage = /\b(?:rate[\s_-]+limit(?:ed|[\s_-]+(?:exceeded|reached))|too[\s_-]+many[\s_-]+requests|(?:server|service|provider|model|system)[\s_-]+(?:is[\s_-]+)?(?:busy|overloaded|unavailable)|(?:request|connection|read|connect)[\s_-]+(?:timed[\s_-]+out|timeout|reset|closed)|(?:connection[\s_-]+refused|socket[\s_-]+hang[\s_-]+up|fetch[\s_-]+failed))\b|(?:服务|服务器|模型|系统)(?:暂时|当前|目前)?(?:繁忙|忙碌|过载|不可用)|请求(?:频率|速率|次数)(?:过高|超限|超出限制)|请求(?:超时|被限流)|连接(?:超时|被重置|断开)/i

/** Determine whether another provider request may succeed without changing input. */
export function isTransientFailure(failure) {
  if (!failure || typeof failure !== 'object') return false
  const code = typeof failure.code === 'string' ? failure.code.trim().toUpperCase().replace(/[\s-]+/g, '_') : ''
  const message = typeof failure.message === 'string' ? failure.message : ''
  const status = Number.isInteger(failure.status) ? failure.status : undefined
  const codeStatus = /^(?:HTTP_)?(\d{3})$/.exec(code)
  const messageStatus = /^(?:error:\s*)?(?:HTTP(?:\/\d(?:\.\d)?)?\s+)?([45]\d\d)(?=\s|:|$)/i.exec(message.trim())
  const http = status ?? Number(codeStatus?.[1] ?? messageStatus?.[1])
  if (permanentCode.test(code) || permanentMessage.test(message)) return false
  if (Number.isFinite(http)) {
    if (http === 408 || http === 429 || [500, 502, 503, 504, 529].includes(http)) return true
    if (http >= 400) return false
  }
  return transientCodes.has(code) || transientMessage.test(message) ||
    /^(?:busy|overloaded|rate_limit(?:_error)?|繁忙|系统负载过高|当前负载已满)(?:$|[,，。：:!！])/i.test(message.trim())
}

/** Local exponential backoff with up to 10% jitter, respecting provider minimums. */
export function retryDelayMs(failure, attempt, random = Math.random) {
  const exponent = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt) - 1) : 0
  const base = Math.min(60_000, 2_000 * 2 ** Math.min(exponent, 5))
  const sample = random()
  const jitter = Number.isFinite(sample) ? Math.max(0, Math.min(1, sample)) : 0
  const local = Math.min(60_000, Math.round(base * (1 + 0.1 * jitter)))
  const provider = failure?.providerRetryAfterMs
  return Number.isFinite(provider) && provider > 0 ? Math.max(local, provider) : local
}
