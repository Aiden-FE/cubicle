/**
 * Bridge types exposed by src/preload/index.cjs on window.cubicle.
 */
export interface EventEnvelope {
  v: 1;
  kind: "event";
  id: string;
  topic: string;
  payload: unknown;
  ts: number;
}

export interface BridgeError {
  code: string;
  message: string;
}

export interface CubicleBridge {
  /** Resolves with the reply payload; rejects with a plain {@link BridgeError} (Error subclasses do not survive contextBridge). */
  invoke(method: string, payload?: unknown, options?: { timeoutMs?: number }): Promise<unknown>;
  subscribe(topic: string, handler: (event: EventEnvelope) => void): () => void;
  /** 票 13: 关于页 metadata（main 的业务，不走 AgentHost 信封总线）。 */
  appInfo(): Promise<AppInfo>;
  appUpdates(action: "state" | "check" | "download" | "install" | "automatic" | "release", value?: boolean): Promise<AppUpdateState | null>;
  onAppUpdateState(handler: (state: AppUpdateState) => void): () => void;
  /** 打开员工工作区（main 从 employeeId 推路径，渲染进程不传路径）。 */
  openWorkspace(employeeId: number): Promise<string>;
  /** 通过系统对话框选择目录，取消时返回 null。 */
  pickWorkspaceFolder(): Promise<string | null>;
  pickSkillFolder(): Promise<unknown>;
  exportRolePackage(input: unknown): Promise<boolean>;
  pickRolePackage(): Promise<unknown>;
  /** 先显示原生确认框，确认后初始化选择的目录。 */
  confirmInitializeWorkspace(workspaceRoot: string, scope?: object): Promise<{ initialized: boolean; error?: string }>;
  /** 按项目组 ID 打开已绑定目录，成功时返回空字符串。 */
  openProjectGroupWorkspace(groupId: number): Promise<string>;
}

export interface AppUpdateState {
  automatic: boolean;
  phase: "unsupported" | "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "installing" | "failed";
  version: string | null;
  percent: number | null;
  error: string | null;
}

/** Main-process app metadata for the About overlay (ticket 13). */
export interface AppInfo {
  productName: string;
  version: string;
  versionSource: "app" | "package" | "fallback";
  mismatch: boolean;
  packageVersion: string | null;
  electron: string | null;
  packaged: boolean;
  dataDir: string;
}

/** Topic names mirrored from src/shared/envelope.mjs TOPICS (realm boundary). */
export const TOPICS = {
  hostStatus: "host.status",
  domainChanged: "domain.changed",
  runEvent: "run.event",
};

declare global {
  interface Window {
    cubicle: CubicleBridge;
  }
}
