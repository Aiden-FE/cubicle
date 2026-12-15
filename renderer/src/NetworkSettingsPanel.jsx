import React, { useEffect, useRef, useState } from "react";

/** @typedef {"system" | "direct" | "manual"} NetworkMode */
/** @typedef {{ mode: NetworkMode, proxyUrl: string }} NetworkSettings */

/** @param {unknown} value @returns {value is NetworkMode} */
function isNetworkMode(value) {
  return value === "system" || value === "direct" || value === "manual";
}

/** @param {unknown} payload @returns {NetworkSettings} */
function readSettings(payload) {
  const result = /** @type {Partial<NetworkSettings> | null} */ (payload);
  if (!isNetworkMode(result?.mode) || typeof result.proxyUrl !== "string") {
    throw new Error("应用返回的网络设置格式无效。");
  }
  return { mode: result.mode, proxyUrl: result.proxyUrl };
}

/** @param {string} value */
function isHttpProxy(value) {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    return Boolean(new URL(value).hostname);
  } catch {
    return false;
  }
}

/** @param {unknown} error @param {string} fallback */
function errorMessage(error, fallback) {
  const message = /** @type {{ message?: unknown } | null} */ (error)?.message;
  return typeof message === "string" && message ? message : fallback;
}

export function NetworkSettingsPanel() {
  const [settings, setSettings] = useState(/** @type {NetworkSettings | null} */ (null));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [proxyError, setProxyError] = useState("");
  const [saved, setSaved] = useState(false);
  const proxyInput = useRef(/** @type {HTMLInputElement | null} */ (null));
  const savingRef = useRef(false);

  useEffect(() => {
    let active = true;
    window.cubicle.invoke("settings.network.get").then((payload) => {
      if (active) setSettings(readSettings(payload));
    }).catch((failure) => {
      if (active) setError(errorMessage(failure, "读取网络设置失败。"));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [attempt]);

  function retry() {
    setError("");
    setLoading(true);
    setAttempt((value) => value + 1);
  }

  /** @param {NetworkSettings} next */
  function change(next) {
    setSettings(next);
    setError("");
    setProxyError("");
    setSaved(false);
  }

  /** @param {React.FormEvent<HTMLFormElement>} event */
  async function save(event) {
    event.preventDefault();
    if (loading || savingRef.current || !settings) return;
    setError("");
    setProxyError("");
    setSaved(false);
    const { mode } = settings;
    const proxyUrl = mode === "manual" ? settings.proxyUrl.trim() : "";
    if (mode === "manual" && !isHttpProxy(proxyUrl)) {
      setProxyError("请输入有效的 HTTP 或 HTTPS 代理地址。");
      proxyInput.current?.focus();
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const payload = await window.cubicle.invoke("settings.network.set", { mode, proxyUrl });
      setSettings(readSettings(payload));
      setSaved(true);
    } catch (failure) {
      setError(errorMessage(failure, "保存网络设置失败。"));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const disabled = loading || saving || !settings;

  return (
    <form className="personnel-stack" data-testid="network-settings" aria-busy={loading || saving} noValidate
      onSubmit={(event) => void save(event)}>
      <div className="settings-section-head">
        <div>
          <div className="settings-section-title">网络代理</div>
          <div className="settings-section-hint" id="network-mode-hint">用于模型请求、学院下载与 HTTP MCP。外部命令或插件自己的网络客户端按各自的配置连接。</div>
        </div>
      </div>
      <label className="personnel-field">连接方式
        <select data-testid="network-mode" aria-describedby="network-mode-hint" value={settings?.mode ?? "system"} disabled={disabled}
          onChange={(event) => {
            const mode = event.target.value;
            if (settings && isNetworkMode(mode)) change({ ...settings, mode });
          }}>
          <option value="system">跟随系统（默认）</option>
          <option value="direct">直接连接</option>
          <option value="manual">手动代理</option>
        </select>
      </label>
      {settings?.mode === "manual" && (
        <label className="personnel-field">代理地址
          <input ref={proxyInput} data-testid="network-proxy-url" inputMode="url" autoComplete="off" spellCheck={false}
            placeholder="http://127.0.0.1:7890" value={settings.proxyUrl} required disabled={disabled}
            aria-invalid={Boolean(proxyError)} aria-describedby={proxyError ? "network-proxy-error" : undefined}
            onChange={(event) => change({ ...settings, proxyUrl: event.target.value })} />
        </label>
      )}
      {proxyError && <p id="network-proxy-error" className="personnel-notice" role="alert">{proxyError}</p>}
      {error && <p className="personnel-notice" role="alert">{error}</p>}
      {saved && <p className="personnel-muted" role="status">已保存网络设置。</p>}
      {!loading && !settings ? (
        <button type="button" className="personnel-button" onClick={retry}>重新读取</button>
      ) : (
        <button type="submit" className="personnel-button personnel-primary" data-testid="network-save" disabled={disabled}>
          {loading ? "读取中…" : saving ? "保存中…" : "保存"}
        </button>
      )}
    </form>
  );
}
