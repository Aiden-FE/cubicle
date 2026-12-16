import React, { useState, useEffect } from "react";
import { AcademyDialog, errorText, resourceVersionId } from "./AcademyModal.jsx";

/** @typedef {import("../../src/shared/academy-batch.js").Summary} Summary */
/** @typedef {import("../../src/shared/academy-batch.js").Batch} Batch */
const labels = { running: "执行中", queued: "等待中", paused: "待确认恢复", done: "已完成", cancelled: "已取消" };

/** @param {Summary["state"]} state */
const active = (state) => state === "running" || state === "queued";

/** @param {{online:boolean}} props */
export function BatchRecovery({ online }) {
  const [notice, setNotice] = useState(0);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!online) return;
    let live = true;
    window.cubicle
      .invoke("academy.batch.list")
      .then((data) => {
        if (live) setNotice(/** @type {Summary[]} */ (data).filter((j) => j.state === "paused").length);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [online]);
  return (
    <>
      {!!notice && (
        <aside className="batch-recovery">
          学院有 {notice} 个批次等待恢复
          <button
            type="button"
            className="academy-button"
            onClick={() => {
              setShow(true);
              setNotice(0);
            }}
          >
            查看
          </button>
          <button type="button" className="academy-button" onClick={() => setNotice(0)}>
            稍后
          </button>
        </aside>
      )}
      {show && <BatchTasks onClose={() => setShow(false)} />}
    </>
  );
}

/** @param {{id?:string,onClose:()=>void}} props */
export function BatchTasks({ id = "", onClose }) {
  const [rev, refresh] = useState(0);
  const [selected, select] = useState(id);
  const [jobs, setJobs] = useState(/** @type {Summary[]} */ ([]));
  /** @typedef {{total:number, rows:{text:string,key:string,message:string,status:string,slot?:string}[]}} Page */
  const [page, setPage] = useState(/** @type {Page|null} */ (null));
  const [offset, setOffset] = useState(0);
  const [exclude, setExclude] = useState(new Set(/** @type {string[]} */ ([])));
  const current = jobs.find((j) => j.id === selected);
  useEffect(() => {
    setExclude(new Set());
    setOffset(0);
    setPage(null);
  }, [selected]);
  useEffect(() => {
    let live = true;
    if (selected && current && !active(current.state)) {
      window.cubicle.invoke("academy.batch.detail", { id: selected, offset }).then(
        (data) => {
          if (live) setPage(/** @type {Page} */ (data));
        },
        (cause) => {
          if (live) setError(errorText(cause));
        },
      );
    }
    return () => {
      live = false;
    };
  }, [selected, current?.state, offset, rev]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [point, setPoint] = useState(/** @type {{id:string,time:number,count:number}|null} */ (null));
  const [confirm, setConfirm] = useState("");
  const [report, setReport] = useState("");

  useEffect(() => {
    let live = true,
      timer = 0;
    async function read() {
      try {
        const [list, undo] = await Promise.all([
          window.cubicle.invoke("academy.batch.list"),
          window.cubicle.invoke("academy.batch.undoInfo"),
        ]);
        if (!live) return;
        const data = /** @type {Summary[]} */ (list);
        setPoint(/** @type {typeof point} */ (undo));
        setJobs(data);
        if (data.some((j) => active(j.state))) timer = window.setTimeout(read, 450);
      } catch (cause) {
        if (live) setError(errorText(cause));
      }
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [selected, rev]);
  /** @param {string} action */
  async function act(action) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (action === "undo") {
        const { restored, issues } = /** @type {{restored:number,issues:string[]}} */ (
          await window.cubicle.invoke("academy.batch.undo", confirm)
        );
        setReport("已恢复 " + restored + " 项。" + issues.join("、"));
        setConfirm("");
      } else
        await window.cubicle.invoke(
          "academy.batch." + action,
          action === "retry" ? { id: selected, exclude: [...exclude] } : selected,
        );
      setPage(null);
      setExclude(new Set());
      setOffset(0);
      refresh((n) => n + 1);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  /** @param {Summary} j */
  function description(j) {
    const status = j.state === "done" && j.failed ? "有失败项" : labels[j.state];
    return status + " · 成功 " + j.done + " · 失败 " + j.failed + " · 共 " + j.total + " 项";
  }
  return (
    <AcademyDialog title="批量任务" testId="batch-result" onClose={onClose}>
      <section className="academy-modal-body">
        {error && <p role="alert">{error}</p>}
        {report && <p role="status">{report}</p>}
        {!selected && point && (
          <div className="batch-line">
            <span>
              最近一次角色变更 · {new Date(point.time).toLocaleString()} · {point.count} 个角色
            </span>
            {confirm === point.id && (
              <p>将恢复本次更改的角色配置，保留之后的手动修改和已安装资源。此操作不能重做。</p>
            )}
            <button
              type="button"
              className="academy-button"
              data-testid="batch-undo"
              disabled={busy || jobs.some((j) => active(j.state))}
              onClick={() => (confirm === point.id ? void act("undo") : setConfirm(point.id))}
            >
              {confirm === point.id ? "确认撤销" : "撤销角色变更"}
            </button>
            {confirm && (
              <button type="button" className="academy-button" onClick={() => setConfirm("")}>
                取消
              </button>
            )}
          </div>
        )}
        {!selected && !jobs.length && <p>还没有批量任务。</p>}
        {!selected &&
          jobs.map((j) => (
            <button type="button" className="batch-record" key={j.id} onClick={() => select(j.id)}>
              <strong>
                {new Date(j.time).toLocaleString()} · 安装 {j.resources} 项 · 角色 {j.roles} 个
              </strong>
              <span>{description(j)}</span>
            </button>
          ))}
        {selected && current && (
          <>
            <strong>{description(current)}</strong>
            {active(current.state) && <progress value={current.done + current.failed} max={current.total || 1} />}
            {current.state === "paused" && <p>确认后核对版本、已安装内容和角色容量，仅继续未完成的工作。</p>}
            {current.state === "done" && current.roles > 0 && (
              <span className="batch-target-done">目标角色 · {current.roles} 个</span>
            )}
            {!!current.failed && current.state === "done" && (
              <p>重试前可取消勾选失败的分配项。取消某角色的全部失败项即可跳过该角色。</p>
            )}
            {page && !active(current.state) && (
              <>
                <div>
                  {page.rows.map((row, i) => {
                    const key = row.key + "/" + row.slot;
                    return (
                      <div className="batch-line" key={i}>
                        <label className="academy-check-row">
                          {row.status === "failed" && row.slot && current.state === "done" && (
                            <input
                              type="checkbox"
                              checked={!exclude.has(key)}
                              onChange={(e) => {
                                const next = new Set(exclude);
                                e.target.checked ? next.delete(key) : next.add(key);
                                setExclude(next);
                              }}
                            />
                          )}
                          {row.key && row.key + " · "}
                          {row.text}
                        </label>
                        <span>{row.message}</span>
                      </div>
                    );
                  })}
                </div>
                {page.total > 50 && (
                  <div className="batch-line">
                    <button
                      type="button"
                      className="academy-button"
                      disabled={!offset}
                      onClick={() => setOffset(offset - 50)}
                    >
                      上一页
                    </button>
                    {offset + 1}–{Math.min(offset + 50, page.total)} / {page.total}
                    <button
                      type="button"
                      className="academy-button"
                      disabled={offset + 50 >= page.total}
                      onClick={() => setOffset(offset + 50)}
                    >
                      下一页
                    </button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </section>
      <footer className="academy-modal-footer">
        {selected && (
          <button type="button" className="academy-button" onClick={() => select("")}>
            全部任务
          </button>
        )}
        {current && (active(current.state) || current.state === "paused") && (
          <button type="button" disabled={busy} className="academy-button" onClick={() => act("cancel")}>
            取消剩余任务
          </button>
        )}
        {current?.state === "paused" && (
          <button type="button" disabled={busy} className="academy-button" onClick={() => act("resume")}>
            确认继续
          </button>
        )}
        {!!current?.failed && current.state === "done" && (
          <button
            type="button"
            disabled={busy}
            className="academy-button"
            data-testid="batch-retry"
            onClick={() => act("retry")}
          >
            重试失败项
          </button>
        )}
        <button type="button" className="academy-button primary" onClick={onClose}>
          {current && active(current.state) ? "后台执行" : "关闭"}
        </button>
      </footer>
    </AcademyDialog>
  );
}
