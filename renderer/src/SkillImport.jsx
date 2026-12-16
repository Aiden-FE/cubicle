import React, { useState } from "react";
import { AcademyDialog, errorText } from "./AcademyModal.jsx";

/**
 * @typedef {{name: string, url: string}} Choice
 * @typedef {{ entry: import("./AcademyPanel.jsx").ResourceRef & {name: string, url: string},
 *   markdown: string, truncated: boolean, files: string[], installed: boolean }} Preview
 * @typedef {import("./AcademyPanel.jsx").InstallResult} InstallResult
 */

/** @param {{onClose: () => void, onInstall: (result: InstallResult) => void}} props */
export function SkillImport({ onClose, onInstall }) {
  const [source, setSource] = useState("");
  const [choices, setChoices] = useState(/** @type {Choice[]} */ ([]));
  const [choice, setChoice] = useState("");
  const [preview, setPreview] = useState(/** @type {Preview | null} */ (null));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  /** @param {boolean} local */
  async function proceed(local) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (preview) {
        const result = /** @type {InstallResult} */ (await window.cubicle.invoke("academy.skill.install", {
          sha256: preview.entry.sha256, confirmed: true,
        }));
        onInstall(result);
        return;
      }
      const response = local ? await window.cubicle.pickSkillFolder()
        : await window.cubicle.invoke("academy.skill.github", choice || source.trim(), { timeoutMs: 120_000 });
      const data = /** @type {Preview | {choices: Choice[]} | null} */ (response);
      if (!data) return;
      if ("choices" in data) {
        setChoices(data.choices);
        setChoice(data.choices[0].url);
      } else setPreview(data);
    } catch (cause) {
      const message = errorText(cause).replace(/^(?:Error invoking remote method .*?: )?(?:Error: )?(?:[a-z_]+: )+/, "");
      setError(message + (!local && !preview && /HTTP|fetch|net::|timeout/i.test(message)
        ? "。请检查公开仓库地址和网络，或下载后从本地导入。" : ""));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AcademyDialog title={preview ? "确认第三方技能" : "导入技能"} testId="academy-import-dialog"
      onClose={onClose} busy={busy} onSubmit={(event) => { event.preventDefault(); void proceed(false); }}>
      <div className="academy-modal-body" key={preview ? "preview" : "source"}>
        {preview ? <>
          <p><strong>{preview.entry.name}</strong> · 本地版本 {preview.entry.version}{preview.installed && " · 已安装"}</p>
          <p className="academy-limit">{preview.entry.url}</p>
          <details open><summary>SKILL.md{preview.truncated && "（仅预览前 65,536 个字符）"}</summary>
            <pre className="academy-markdown">{preview.markdown}</pre>
          </details>
          <details><summary>包含 {preview.files.length} 个文件</summary><pre className="academy-markdown">{preview.files.join("\n")}</pre></details>
          <p className="academy-limit">SHA-256　{preview.entry.sha256}</p>
          <p className="academy-banner">第三方技能未经 Cubicle 审核。员工可能按其中的指令运行脚本，请核对来源和文件后再安装。</p>
        </> : <>
          <label>公开 GitHub 仓库或技能链接
            <input type="text" className="academy-input" data-testid="academy-source" value={source} disabled={busy}
              maxLength={2048} placeholder="owner/repo 或 https://github.com/…" onChange={(event) => {
                setSource(event.target.value); setChoices([]); setChoice(""); setError("");
              }} />
          </label>
          {choices.length > 0 && <label>找到 {choices.length} 个技能，选择要安装的目录
            <select className="academy-input" value={choice} disabled={busy} onChange={(event) => setChoice(event.target.value)}>
              {choices.map((item) => <option value={item.url} key={item.url}>{item.name}</option>)}
            </select>
          </label>}
          <p className="academy-limit">也可以粘贴目录或 SKILL.md 链接。预览会读取技能和附带文件，确认后才安装。</p>
          <div className="academy-local-import">
            <button type="button" className="academy-button" data-testid="academy-local" disabled={busy}
              onClick={() => void proceed(true)}>选择本地文件夹</button>
            <p className="academy-limit">选择直接包含 SKILL.md 的文件夹，文件只保存在本机。</p>
          </div>
        </>}
        {error && <p className="academy-banner" role="alert">{error}</p>}
      </div>
      <footer className="academy-modal-footer">
        <button type="button" className="academy-button" disabled={busy}
          onClick={() => { if (preview) { setPreview(null); setError(""); } else onClose(); }}>{preview ? "返回" : "取消"}</button>
        <button type="submit" className="academy-button primary" data-testid="academy-import-submit"
          disabled={busy || (!preview && !source.trim())}>
          {busy ? "处理中…" : preview ? preview.installed ? "查看已安装版本" : "确认安装" : "预览技能"}
        </button>
      </footer>
    </AcademyDialog>
  );
}
