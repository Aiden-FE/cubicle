import React, { useEffect, useState } from "react";

export function AppUpdates() {
  const [state, setState] = useState(/** @type {import('./bridge').AppUpdateState | null} */ (null));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    let receivedEvent = false;
    const unsubscribe = window.cubicle.onAppUpdateState((next) => {
      receivedEvent = true;
      setState(next);
    });
    window.cubicle.appUpdates("state").then((next) => {
      if (active && !receivedEvent) setState(next);
    }).catch(() => {
      if (active) setError("无法读取更新状态。");
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  /** @param {Parameters<Window['cubicle']['appUpdates']>[0]} action @param {boolean} [value] */
  async function run(action, value) {
    setError("");
    if (action === "automatic") setSaving(true);
    try {
      await window.cubicle.appUpdates(action, value);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "更新操作失败。");
    } finally {
      if (action === "automatic") setSaving(false);
    }
  }

  if (!state) return error ? <p role="alert">{error}</p> : null;
  const { phase, automatic, version, percent } = state;
  const busy = ["checking", "downloading", "installing"].includes(phase);
  const labels = {
    checking: "正在检查更新…",
    current: "已是最新版本。",
    available: `发现新版本 ${version}`,
    downloading: percent === null ? "正在下载更新…" : `正在下载更新 ${percent}%`,
    ready: `新版 ${version} 已下载。`,
    installing: "正在准备重启安装…",
  };
  const status = labels[/** @type {keyof typeof labels} */ (phase)];

  return (
    <section className="personnel-stack" aria-label="应用更新" data-testid="app-updates">
      {phase === "unsupported" ? <p>当前版本不支持应用内更新。</p> : <>
        <label className="settings-check">
          <input type="checkbox" checked={automatic} disabled={saving || phase === "installing"} onChange={(event) => void run("automatic", event.target.checked)} />
          <span>自动更新</span>
        </label>
        {status ? <div role="status">{status}</div> : null}
        <div className="personnel-actions">
          <button className="personnel-button" type="button" disabled={busy || phase === "ready"} onClick={() => void run("check")}>检查更新</button>
          {phase === "available" ? <button className="personnel-button personnel-primary" type="button" onClick={() => void run("download")}>下载更新</button> : null}
          {phase === "ready" ? <button className="personnel-button personnel-primary" type="button" onClick={() => void run("install")}>重启并更新</button> : null}
        </div>
      </>}
      {state.error || error ? <div role="alert">{error || state.error}</div> : null}
      {phase === "unsupported" || state.error ? <div>
        <button className="personnel-button" type="button" onClick={() => void run("release")}>前往 GitHub 下载</button>
      </div> : null}
    </section>
  );
}
