import React, { useState } from "react";
import { AcademyDialog, errorText } from "./AcademyModal.jsx";
import { BatchPreview } from "./AcademyBatch.jsx";

/** @typedef {{name:string, token:string}} Choice */
/** @typedef {import("./AcademyPanel.jsx").ResourceEntry} Entry */
/** @typedef {{entry: Entry, markdown:string, truncated:boolean, files:string[], installed:boolean}} Preview */

/** @param {{roles:import("./AcademyPanel.jsx").AcademyRole[],onClose:()=>void, installed:Entry[], onStart:(id:string)=>void}} props */
export function SkillImport({ roles, onClose, installed, onStart }) {
  const [source, setSource] = useState("");
  const [choices, setChoices] = useState(/** @type {Choice[]} */ ([]));
  const [selected, setSelected] = useState(new Set(/** @type {string[]} */ ([])));
  const [query, setQuery] = useState("");
  const [result, setResult] = useState(/** @type {{path:string,preview?:Preview,error?:string}[]} */ ([]));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const filtered = choices.filter((c) => c.name.toLowerCase().includes(query.toLowerCase()));
  /** @type {Map<string,Choice[]>} */
  const groups = new Map();
  for (const c of filtered) {
    const group = c.name.includes("/") ? c.name.slice(0, c.name.lastIndexOf("/")) : "根目录";
    groups.set(group, [...(groups.get(group) ?? []), c]);
  }
  /** @param {Choice[]} list @param {boolean} add */
  function select(list, add) {
    const next = new Set(selected);
    for (const { token } of list) add ? next.add(token) : next.delete(token);
    setSelected(next);
  }
  /** @param {boolean} local */
  async function proceed(local) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (choices.length) {
        const previews = [];
        for (const item of choices.filter((c) => selected.has(c.token))) {
          setProgress("正在预览 " + (previews.length + 1) + " / " + selected.size);
          try {
            const preview = /** @type {Preview} */ (
              await window.cubicle.invoke("academy.skill.choice", item.token, { timeoutMs: 120000 })
            );
            previews.push({ path: item.name, preview });
          } catch (cause) {
            previews.push({ path: item.name, error: errorText(cause) });
          }
        }
        setResult(previews);
        return;
      }
      const response = local
        ? await window.cubicle.pickSkillFolder()
        : await window.cubicle.invoke("academy.skill.github", source.trim(), { timeoutMs: 120000 });
      const data = /** @type {Preview | {choices:Choice[]} | null} */ (response);
      if (!data) return;
      if ("choices" in data) setChoices(data.choices);
      else setResult([{ path: data.entry.name, preview: data }]);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
      setProgress("");
    }
  }
  if (result.length) {
    const entries = result.flatMap(({ preview: p }) =>
      p
        ? [
            {
              ...p.entry,
              compatible: true,
              installed: p.installed,
              key: "skill:" + p.entry.id + "@" + p.entry.version,
            },
          ]
        : [],
    );
    return (
      <BatchPreview
        roles={roles}
        entries={entries}
        installed={installed}
        onClose={() => setResult([])}
        onStart={onStart}
      >
        <p className="academy-banner">第三方技能未经 Cubicle 审核。请核对来源、指令与脚本。预览失败的目录将跳过。</p>
        {result.map(({ path, preview: p, error }) =>
          p ? (
            <details key={path} open={result.length === 1}>
              <summary>
                {path} · {p.entry.name} · {p.files.length} 个文件
              </summary>
              <p>{p.entry.url}</p>
              <p>SHA-256　{p.entry.sha256}</p>
              <pre className="academy-markdown">{p.files.join("\n")}</pre>
              <pre className="academy-markdown">
                {p.markdown}
                {p.truncated && "…（仅预览前 65,536 个字符）"}
              </pre>
            </details>
          ) : (
            <p key={path} role="alert">
              {path} · {error}
            </p>
          ),
        )}
      </BatchPreview>
    );
  }
  return (
    <AcademyDialog
      title="导入技能"
      testId="academy-import-dialog"
      onClose={onClose}
      busy={busy}
      onSubmit={() => void proceed(false)}
    >
      <div className="academy-modal-body">
        {choices.length ? (
          <>
            <input
              type="search"
              className="academy-input"
              placeholder="搜索目录"
              aria-label="搜索目录"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="batch-line">
              <span>
                已选 {selected.size} / {choices.length}
              </span>
              <button type="button" className="academy-button" onClick={() => select(filtered, true)}>
                全选结果
              </button>
              <button type="button" className="academy-button" onClick={() => select(choices, false)}>
                清空
              </button>
            </div>
            {[...groups].map(([name, items]) => (
              <fieldset key={name} disabled={busy}>
                <legend>
                  <label className="academy-check-row">
                    <input
                      type="checkbox"
                      checked={items.every((i) => selected.has(i.token))}
                      onChange={(e) => select(items, e.target.checked)}
                    />
                    {name}
                  </label>
                </legend>
                {items.map((c) => (
                  <label key={c.token} className="academy-check-row">
                    <input
                      type="checkbox"
                      checked={selected.has(c.token)}
                      onChange={(e) => select([c], e.target.checked)}
                    />
                    {c.name}
                  </label>
                ))}
              </fieldset>
            ))}
          </>
        ) : (
          <>
            <label>
              公开 GitHub 仓库或技能链接
              <input
                className="academy-input"
                data-testid="academy-source"
                value={source}
                disabled={busy}
                placeholder="owner/repo 或 https://github.com/…"
                onChange={(e) => setSource(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="academy-button"
              data-testid="academy-local"
              disabled={busy}
              onClick={() => void proceed(true)}
            >
              选择本地文件夹
            </button>
            <p className="academy-limit">支持扫描包含多个 SKILL.md 的父目录。选择本地文件夹时，文件只保存在本机。</p>
          </>
        )}
        {error && (
          <p className="academy-banner" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="academy-modal-footer">
        <button
          type="button"
          className="academy-button"
          disabled={busy}
          onClick={() => {
            if (!choices.length) return onClose();
            setChoices([]);
            setSelected(new Set());
            setQuery("");
          }}
        >
          {choices.length ? "返回" : "取消"}
        </button>
        <button
          type="submit"
          className="academy-button primary"
          data-testid="academy-import-submit"
          disabled={busy || (choices.length ? !selected.size : !source.trim())}
        >
          {busy ? progress || "扫描中…" : "预览技能"}
        </button>
      </footer>
    </AcademyDialog>
  );
}
