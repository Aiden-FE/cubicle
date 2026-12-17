import React, { useState } from "react";
import { CubicleLogo } from "./BrandLogo.jsx";
import { useDialog } from "./useDialog.js";

const STEPS = ["欢迎", "公司信息", "项目组"];

/**
 * First-run setup for a database that does not yet have a usable office.
 * The wizard only creates the company and project group. Employees and Git
 * workspaces remain available from the office after the initial state exists.
 *
 * @param {{
 *   snapshot: import("./App.jsx").OfficeSnapshotData,
 *   onComplete: () => Promise<void> | void,
 *   onSkip: () => void,
 * }} props
 */
export function OnboardingWizard({ snapshot, onComplete, onSkip }) {
  const [step, setStep] = useState(1);
  const [companyName, setCompanyName] = useState("我的公司");
  const [groupName, setGroupName] = useState("我的第一个项目");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const dialogRef = useDialog(() => { if (!busy) onSkip(); });

  const company = snapshot.companies.find((entry) => entry.id === snapshot.activeCompanyId) ?? snapshot.companies[0] ?? null;
  const hasCompany = snapshot.companies.length > 0;
  const hasGroup = snapshot.groups.length > 0 && snapshot.activeGroupId !== null;

  function next() {
    setError(null);
    setStep((current) => Math.min(3, current + 1));
  }

  function back() {
    setError(null);
    setStep((current) => Math.max(1, current - 1));
  }

  async function finish() {
    if (busy) return;
    const trimmedCompany = companyName.trim();
    const trimmedGroup = groupName.trim();
    if ((!hasCompany && !trimmedCompany) || (!hasGroup && !trimmedGroup)) {
      setError("请填写公司和项目组名称。");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      let companyId = company?.id ?? null;
      if (!companyId) {
        const created = await window.cubicle.invoke("company.create", { name: trimmedCompany });
        companyId = /** @type {{ id: number }} */ (created).id;
      }
      if (!hasGroup) {
        await window.cubicle.invoke("projectGroup.create", { companyId, name: trimmedGroup });
      }
      await onComplete();
      setBusy(false);
    } catch (err) {
      setError(/** @type {{ message?: string }} */ (err ?? {}).message ?? "初始化办公室失败，请重试。");
      setBusy(false);
    }
  }

  return (
    <div className="onboarding-scrim" data-testid="onboarding-scrim">
      <div className="onboarding-dialog" data-testid="onboarding-modal" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="onboarding-title" tabIndex={-1}>
        <header className="onboarding-header">
          <div>
            <div className="onboarding-brand-row">
              <CubicleLogo className="onboarding-brand-logo" />
              <span className="onboarding-kicker">首次设置</span>
            </div>
            <h1 id="onboarding-title">把办公室准备好</h1>
            <p>先建立公司和项目组，接着就能招聘员工、绑定工作区并派出第一张工单。</p>
          </div>
          <button type="button" className="onboarding-close" onClick={onSkip} disabled={busy} aria-label="稍后设置">×</button>
        </header>

        <ol className="onboarding-steps" aria-label="初始化步骤">
          {STEPS.map((title, index) => (
            <li key={title} data-active={step === index + 1 ? "true" : "false"} data-complete={step > index + 1 ? "true" : "false"}>
              <span>{step > index + 1 ? "✓" : index + 1}</span>{title}
            </li>
          ))}
        </ol>

        <main className="onboarding-body">
          {step === 1 ? (
            <section>
              <h2>欢迎来到 Cubicle</h2>
              <p>这里是一间看得见的办公室。公司承载项目组，项目组提供工位，员工会在工位上完成工单。</p>
              <div className="onboarding-points">
                <div><strong>1</strong><span>填写公司名称</span></div>
                <div><strong>2</strong><span>创建第一个项目组</span></div>
                <div><strong>3</strong><span>进入办公室开始招聘</span></div>
              </div>
            </section>
          ) : null}

          {step === 2 ? (
            <section>
              <h2>{hasCompany ? "确认公司" : "先给公司起个名字"}</h2>
              {hasCompany ? (
                <p>检测到已有公司。初始化会在「{company?.name ?? "当前公司"}」下继续。</p>
              ) : (
                <p>公司用于汇总员工、工单和上下班设置，之后可以在左侧切换器中继续添加公司。</p>
              )}
              {!hasCompany ? (
                <label className="onboarding-field">
                  公司名称
                  <input data-testid="onboarding-company-name" value={companyName} onChange={(event) => setCompanyName(event.target.value)} disabled={busy} autoFocus />
                </label>
              ) : null}
            </section>
          ) : null}

          {step === 3 ? (
            <section>
              <h2>{hasGroup ? "项目组已就绪" : "创建第一个项目组"}</h2>
              {hasGroup ? (
                <p>已有项目组，完成设置后会直接进入办公室。</p>
              ) : (
                <>
                  <p>项目组会自动获得 8 个空工位。Git 工作区可以进入办公室后再绑定。</p>
                  <div className="onboarding-template" data-testid="onboarding-template" aria-label="空办公室模板">
                    <strong>空办公室</strong>
                    <span>8 个工位 · 可选 Git 工作区 · 员工按需招聘</span>
                  </div>
                  <label className="onboarding-field">
                    项目组名称
                    <input data-testid="onboarding-group-name" value={groupName} onChange={(event) => setGroupName(event.target.value)} disabled={busy} autoFocus />
                  </label>
                </>
              )}
            </section>
          ) : null}
        </main>

        {error ? <p className="onboarding-error" data-testid="onboarding-error" role="alert">{error}</p> : null}
        <footer className="onboarding-footer">
          <button type="button" className="onboarding-secondary" onClick={onSkip} disabled={busy}>稍后设置</button>
          <span className="onboarding-footer-spacer" />
          {step > 1 ? <button type="button" className="onboarding-secondary" onClick={back} disabled={busy}>上一步</button> : null}
          {step < 3 ? (
            <button type="button" className="onboarding-primary" data-testid="onboarding-next" onClick={next} disabled={busy}>下一步 <span aria-hidden="true">→</span></button>
          ) : (
            <button type="button" className="onboarding-primary" data-testid="onboarding-finish" onClick={() => void finish()} disabled={busy}>{busy ? "正在准备…" : "进入办公室"}</button>
          )}
        </footer>
      </div>
    </div>
  );
}
