import { ApiError } from './api';

export interface ConnectionDiagnosis {
  kind: 'auth' | 'rate_limit' | 'timeout' | 'server' | 'network';
  title: string;
  hint: string;
  action: 'reauth' | 'retry';
}

/**
 * Classify daemon connection errors into concise, actionable user guidance.
 */
export function diagnoseConnectionError(err: unknown, nodeName: string): ConnectionDiagnosis {
  const label = nodeName.trim() || '当前节点';

  if (err instanceof ApiError) {
    if (err.status === 401) {
      return {
        kind: 'auth',
        title: `节点「${label}」认证失效`,
        hint: 'Bearer Token 或密码已变更，请在节点页更新凭证',
        action: 'reauth',
      };
    }
    if (err.status === 429) {
      return {
        kind: 'rate_limit',
        title: `节点「${label}」触发防爆破锁定`,
        hint: err.message || '尝试次数过多，请稍后再试',
        action: 'retry',
      };
    }
    if (err.status === 408) {
      return {
        kind: 'timeout',
        title: `节点「${label}」连接超时`,
        hint: '请检查 Tailscale / 隧道连通性后重试',
        action: 'retry',
      };
    }
    if (err.status >= 500) {
      return {
        kind: 'server',
        title: `节点「${label}」服务异常 (${err.status})`,
        hint: '请在主机执行 pocket-deck doctor 检查守护进程',
        action: 'retry',
      };
    }
  }

  return {
    kind: 'network',
    title: `无法连接节点「${label}」`,
    hint: '请确认 Tailscale 在线且主机 Daemon 正在运行',
    action: 'retry',
  };
}
