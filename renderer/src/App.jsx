import React, { useCallback, useEffect, useRef, useState } from "react";
import { OfficeFloor } from "./OfficeFloor.jsx";
import { HireModal } from "./HireModal.jsx";
import { ChatOverlay } from "./ChatOverlay.jsx";
import { TaskBench } from "./TaskBench.jsx";
import { LeftRail } from "./LeftRail.jsx";
import { RosterPanel } from "./RosterPanel.jsx";
import { WorkClockPanel } from "./WorkClockPanel.jsx";
import { BatchRecovery } from "./BatchTasks.jsx";
import { AcademyPanel } from "./AcademyPanel.jsx";
import { TaskHandle } from "./TaskHandle.jsx";
import { SettingsModal } from "./SettingsModal.jsx";
import { EmployeeEditModal } from "./EmployeeEditModal.jsx";
import { OnboardingWizard } from "./OnboardingWizard.jsx";
import { initialDeskActivity, reduceDeskActivity, expireDeskBlocked } from "./scene/deskActivity.js";
import { initialMotion, advanceMotion, motionOnWork, motionOnRelease } from "./scene/idleMotion.js";
import { walkDurationMs } from "./scene/navigation.js";
import { activeCountFor } from "./scene/handleGroups.js";

// Topic names mirrored from src/shared/envelope.mjs TOPICS (process boundary).
const TOPICS = { hostStatus: "host.status", domainChanged: "domain.changed", runEvent: "run.event" };

/** View tick: fine enough for the 9s/45s idle thresholds, cheap for four desks. */
const DESK_TICK_MS = 500;

export function App() {
  const [snapshot, setSnapshot] = useState(/** @type {OfficeSnapshotData | null} */ (null));
  const [status, setStatus] = useState(/** @type {HostStatusData} */ ({ state: "starting" }));
  const [bridgeError, setBridgeError] = useState(/** @type {string | null} */ (null));
  const [hireDesk, setHireDesk] = useState(/** @type {DeskData | null} */ (null));
  const [chatEmployee, setChatEmployee] = useState(/** @type {DeskOccupantData | null} */ (null));
  const chatEmployeeRef = useRef(/** @type {DeskOccupantData | null} */ (null));
  chatEmployeeRef.current = chatEmployee;
  /**
   * employeeId → 工位状态（票 07）。activity 只由归一化事件流折叠
   * （deskActivity.js）；motion 是空闲时钟（idleMotion.js），仅在无 run
   * 时推进。状态来自真实事件，不是定时器编造。
   */
  const [deskStates, setDeskStates] = useState(/** @type {() => Map<number, DeskState>} */ (() => new Map()));
  const [viewPrefs, setViewPrefs] = useState(/** @type {() => ViewPrefs} */ (readViewPrefs));
  // 票 08 外壳：四个左轨入口 + 右把手各自开合，全是浮层（画布永远 100%）。
  // 票 a03 加入第五个入口「学院」——同样只是浮层。
  const [benchOpen, setBenchOpen] = useState(false);
  const [handleOpen, setHandleOpen] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [dutyOpen, setDutyOpen] = useState(false);
  const [academyOpen, setAcademyOpen] = useState(false);
  const [offDuty, setOffDuty] = useState(false);
  const [settingsLevel, setSettingsLevel] = useState("global");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editEmployee, setEditEmployee] = useState(/** @type {RosterEmployeeData | null} */ (null));
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [benchTaskId, setBenchTaskId] = useState(/** @type {number | null} */ (null));
  const lastHostState = useRef(/** @type {string | null} */ (null));

  /**
   * Left-side overlays are mutually exclusive (they share the same corner and
   * used to stack into a 60px sliver). The right-edge 工单把手 is deliberately
   * allowed to stay open beside the 工单台 — ticket 08's acceptance exercises
   * both at once. Chat/hire are modal-ish and close everything.
   */
  const closeLeftOverlays = useCallback(() => {
    setBenchOpen(false);
    setRosterOpen(false);
    setDutyOpen(false);
    setAcademyOpen(false);
    setBenchTaskId(null);
  }, []);

  const closeAllOverlays = useCallback(() => {
    closeLeftOverlays();
    setHandleOpen(false);
    setChatEmployee(null);
    setEditEmployee(null);
    setSettingsOpen(false);
  }, [closeLeftOverlays]);

  const openBench = useCallback((/** @type {number | null} */ taskId = null) => {
    closeLeftOverlays();
    setBenchTaskId(taskId);
    setBenchOpen(true);
  }, [closeLeftOverlays]);

  const toggleBench = useCallback(() => {
    if (benchOpen) {
      setBenchOpen(false);
      setBenchTaskId(null);
    } else openBench(null);
  }, [benchOpen, openBench]);

  const toggleRoster = useCallback(() => {
    const next = !rosterOpen;
    closeLeftOverlays();
    setRosterOpen(next);
  }, [rosterOpen, closeLeftOverlays]);

  const toggleDuty = useCallback(() => {
    const next = !dutyOpen;
    closeLeftOverlays();
    setDutyOpen(next);
  }, [dutyOpen, closeLeftOverlays]);

  const toggleAcademy = useCallback(() => {
    const next = !academyOpen;
    closeLeftOverlays();
    setAcademyOpen(next);
  }, [academyOpen, closeLeftOverlays]);

  /** Settings is the global modal: it clears every other overlay (Q20 A). */
  const openSettings = useCallback((level = "global") => {
    setSettingsLevel(level);
    closeAllOverlays();
    setHireDesk(null);
    setSettingsOpen(true);
  }, [closeAllOverlays]);

  const toggleHandle = useCallback(() => {
    setHandleOpen((open) => !open);
  }, []);

  /** From the handle: switch to the bench and close the handle. */
  const openTaskFromHandle = useCallback((/** @type {number | null | undefined} */ taskId) => {
    if (typeof taskId !== "number") return;
    setHandleOpen(false);
    openBench(taskId);
  }, [openBench]);

  const refresh = useCallback(async () => {
    try {
      const data = /** @type {OfficeSnapshotData} */ (await window.cubicle.invoke("office.get"));
      setSnapshot(data);
      setBridgeError(null);
      // Keep an open chat drawer's employee in sync with the store (engine
      // switches and edits land in the snapshot; the drawer must not go stale).
      const openEmployee = chatEmployeeRef.current;
      if (openEmployee) {
        const fresh = data.desks.map((d) => d.occupant).find((o) => o && o.id === openEmployee.id) ?? null;
        if (fresh) setChatEmployee(fresh);
      }
      // Every seated employee gets a工位 state entry (idle from the moment
      // the view learns about them); existing live states are kept.
      setDeskStates((prev) => {
        const seated = new Set(data.desks.map((desk) => desk.occupant?.id).filter((id) => id !== null && id !== undefined));
        if (seated.size === prev.size && [...seated].every((id) => prev.has(/** @type {number} */ (id)))) return prev;
        const next = new Map(prev);
        const now = Date.now();
        for (const id of seated) {
          if (!next.has(/** @type {number} */ (id))) next.set(/** @type {number} */ (id), { activity: initialDeskActivity(), motion: initialMotion(now) });
        }
        // Do NOT delete states for employees outside the active group: the
        // snapshot only lists the active group's desks, and wiping B's live
        // state when switching to A made a working employee look idle on return.
        return next;
      });
    } catch (err) {
      setBridgeError(/** @type {Error & { code?: string }} */ (err).code ?? "office_get_failed");
    }
  }, []);

  /** Fold one normalized engine event into its desk (事件驱动，唯一的忙/屏幕来源). */
  const foldRunEvent = useCallback((/** @type {number} */ employeeId, /** @type {RunEventData["event"]} */ event) => {
    setDeskStates((prev) => {
      const now = Date.now();
      const entry =
        prev.get(employeeId) ?? { activity: initialDeskActivity(), motion: initialMotion(now) };
      const activity = reduceDeskActivity(entry.activity, /** @type {any} */ (event), now);
      let motion = entry.motion;
      if (event.type === "session_start" || event.type === "tool_execution_start") {
        motion = motionOnWork(motion, now);
      } else if (event.type === "agent_end") {
        motion = motionOnRelease(motion, now);
      }
      if (activity === entry.activity && motion === entry.motion) return prev;
      const next = new Map(prev);
      next.set(employeeId, { activity, motion });
      return next;
    });
  }, []);

  useEffect(() => {
    void refresh();
    const unsubscribeStatus = window.cubicle.subscribe(TOPICS.hostStatus, (envelope) => {
      const payload = /** @type {HostStatusData} */ (envelope.payload);
      setStatus((prev) => ({ ...prev, ...payload }));
      // A host that just (re)appeared: re-pull the domain data even if the
      // view loaded while the host was still down or restarting.
      if (payload.state === "online" && lastHostState.current !== "online") {
        void refresh();
        setDeskStates(new Map());
      }
      lastHostState.current = payload.state;
    });
    const unsubscribeDomain = window.cubicle.subscribe(TOPICS.domainChanged, () => {
      void refresh();
    });
    const unsubscribeRun = window.cubicle.subscribe(TOPICS.runEvent, (envelope) => {
      const payload = /** @type {RunEventData} */ (envelope.payload);
      foldRunEvent(payload.employeeId, payload.event);
      // 票 08: run 收尾后 host 会落任务状态，但没有 domain 事件 —— 重拉一次
      // 快照，左轨公司活跃数与右把手徽标才不会说谎。
      if (payload.event.type === "agent_end") void refresh();
    });
    return () => {
      unsubscribeStatus();
      unsubscribeDomain();
      unsubscribeRun();
    };
  }, [refresh, foldRunEvent]);

  // 票 17: the monitors are part of the office's duty state. The duty phase is
  // time-driven (schedule.get), so this is the same honest 1s poll as the
  // 上下班 panel — no event invents a phase. Off duty makes every monitor black.
  useEffect(() => {
    const companyId = snapshot?.activeCompanyId ?? null;
    if (companyId === null) {
      setOffDuty(false);
      return undefined;
    }
    let disposed = false;
    const refreshPhase = async () => {
      try {
        const info = /** @type {{ status?: { phase?: string } } | null} */ (
          await window.cubicle.invoke("schedule.get", { companyId })
        );
        if (!disposed) setOffDuty(info?.status?.phase === "off");
      } catch {
        if (!disposed) setOffDuty(false);
      }
    };
    void refreshPhase();
    const timer = setInterval(() => void refreshPhase(), 1000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [snapshot?.activeCompanyId]);

  // The idle clock: 摸鱼/咖啡/打水/归位 + fading expired 拒绝 markers. This is
  // the only timer that moves a desk, and advanceMotion/expireDeskBlocked are
  // no-ops while a run is live. Ticket 18: a trip's length depends on the bay
  // it starts from, so the tick needs the employee's desk index.
  const deskIndexByEmployee = useRef(/** @type {Map<number, number>} */ (new Map()));
  deskIndexByEmployee.current = new Map(
    (snapshot?.desks ?? [])
      .map((desk, index) => /** @type {[number, number] | null} */ (desk.occupant ? [desk.occupant.id, index] : null))
      .filter((entry) => entry !== null),
  );
  useEffect(() => {
    const timer = setInterval(() => {
      setDeskStates((prev) => {
        if (prev.size === 0) return prev;
        const now = Date.now();
        let changed = false;
        const next = new Map();
        for (const [employeeId, entry] of prev) {
          const activity = expireDeskBlocked(entry.activity, now);
          const index = deskIndexByEmployee.current.get(employeeId);
          const motion = advanceMotion(
            entry.motion,
            now,
            undefined,
            undefined,
            index === undefined
              ? undefined
              : (/** @type {"coffee" | "water"} */ target) => walkDurationMs(index, target),
          );
          if (activity === entry.activity && motion === entry.motion) {
            next.set(employeeId, entry);
          } else {
            changed = true;
            next.set(employeeId, { activity, motion });
          }
        }
        return changed ? next : prev;
      });
    }, DESK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  /** @param {DeskData} desk */
  const openHire = useCallback((/** @type {DeskData} */ desk) => {
    if (hireDesk) return;
    // A modal may sit above an open bench (ticket 12 deliberately keeps the
    // bench mounted so it can receive budget_* events while hiring). Closing
    // the bench here made the task rows disappear behind the wizard forever.
    setHireDesk(desk);
  }, [hireDesk]);

  /** @param {DeskOccupantData} occupant */
  const openChat = useCallback((/** @type {DeskOccupantData} */ occupant) => {
    closeAllOverlays();
    setChatEmployee(occupant);
  }, [closeAllOverlays]);

  const setViewPref = (/** @type {keyof ViewPrefs} */ key, /** @type {boolean} */ value) => {
    setViewPrefs((prev) => {
      const next = { ...prev, [key]: value };
      saveViewPrefs(next);
      return next;
    });
  };

  // 右把手徽标：当前公司的活跃工单数（进行中 + 待验收），与左轨公司切换器
  // 同一个 taskCounts 口径（activeCountFor 纯函数，node:test 钉死）。
  const handleActive = activeCountFor(
    snapshot ? snapshot.taskCounts?.[String(snapshot.activeCompanyId)] ?? null : null,
  );
  const setupRequired = Boolean(
    snapshot && (
      snapshot.companies.length === 0 ||
      snapshot.groups.length === 0 ||
      snapshot.activeGroupId === null
    ),
  );

  useEffect(() => {
    if (!setupRequired) setOnboardingDismissed(false);
  }, [setupRequired]);

  return (
    <div
      className="office-app"
      data-testid="app-shell"
      data-online={status.state === "online" ? "true" : "false"}
      data-host-state={status.state ?? "unknown"}
      data-off-duty={offDuty ? "true" : "false"}
    >
      <BatchRecovery online={status.state==="online"} />
      <OfficeFloor
        snapshot={snapshot}
        status={status}
        bridgeError={bridgeError}
        offDuty={offDuty}
        setupRequired={setupRequired}
        onStartSetup={() => setOnboardingDismissed(false)}
        onHireAt={openHire}
        onTalkTo={openChat}
        deskStates={deskStates}
        viewPrefs={viewPrefs}
      />
      {setupRequired && !onboardingDismissed && snapshot ? (
        <OnboardingWizard
          snapshot={snapshot}
          onSkip={() => setOnboardingDismissed(true)}
          onComplete={refresh}
        />
      ) : null}
      {/* 全局设置入口：右上角齿轮，替换旧的状态点；所有全局配置收进模态。 */}
      <button
        type="button"
        className="settings-gear"
        data-testid="settings-open"
        aria-expanded={settingsOpen ? "true" : "false"}
        aria-label="打开设置"
        onClick={() => openSettings()}
      >
        ⚙ 设置
      </button>
      {/* 左轨五入口：公司切换 / 工单台 / 花名册 / 上下班 / 学院。工单创建与列表只在
          浮层，主画布永远是办公室（硬约束）。 */}
      <LeftRail onSettings={openSettings}
        snapshot={snapshot}
        onChanged={() => void refresh()}
        benchOpen={benchOpen}
        onToggleBench={toggleBench}
        rosterOpen={rosterOpen}
        onToggleRoster={toggleRoster}
        dutyOpen={dutyOpen}
        onToggleDuty={toggleDuty}
        academyOpen={academyOpen}
        onToggleAcademy={toggleAcademy}
      />
      {benchOpen ? <TaskBench snapshot={snapshot} initialTaskId={benchTaskId} onClose={() => { setBenchOpen(false); setBenchTaskId(null); }} /> : null}
      {rosterOpen ? (
        <RosterPanel
          snapshot={snapshot}
          onClose={() => setRosterOpen(false)}
          onEditEmployee={(employee) => {
            setEditEmployee(employee);
          }}
        />
      ) : null}
      {dutyOpen ? <WorkClockPanel snapshot={snapshot} onClose={() => setDutyOpen(false)} /> : null}
      {academyOpen ? <AcademyPanel company={snapshot?.companies.find(({ id }) => id === snapshot.activeCompanyId)}
        onClose={() => setAcademyOpen(false)} /> : null}
      {/* 右缘任务把手：徽标 = 活跃工单数（进行中+待验收），拉开三段
          进行中 / 待验收 / 档案（done+failed）。 */}
      <button
        type="button"
        className="task-handle"
        data-testid="task-handle"
        data-active={String(handleActive)}
        aria-expanded={handleOpen ? "true" : "false"}
        onClick={toggleHandle}
        title="任务把手：进行中 / 待验收 / 档案"
      >
        工单
        <span className="handle-badge" data-testid="handle-active">{handleActive}</span>
      </button>
      {handleOpen ? <TaskHandle snapshot={snapshot} onClose={() => setHandleOpen(false)} onOpenTask={openTaskFromHandle} /> : null}
      {hireDesk ? <HireModal desk={hireDesk} onClose={() => setHireDesk(null)} /> : null}
      {chatEmployee ? <ChatOverlay employee={chatEmployee} onClose={() => setChatEmployee(null)} /> : null}
      {settingsOpen ? (
        <SettingsModal snapshot={snapshot} initialLevel={settingsLevel}
          viewPrefs={viewPrefs}
          setViewPref={setViewPref}
          status={status}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
      {editEmployee ? (
        <EmployeeEditModal
          employee={editEmployee}
          onClose={() => setEditEmployee(null)}
          onSaved={() => {
            setEditEmployee(null);
            void refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/** localStorage-backed view preference (v1 has no sync — see AGENTS 硬约束). */
const VIEW_PREFS_KEY = "cubicle.viewPrefs";

/** @returns {ViewPrefs} */
function readViewPrefs() {
  const fallback = { plate: true };
  try {
    const raw = window.localStorage.getItem(VIEW_PREFS_KEY);
    if (!raw) return fallback;
    const parsed = /** @type {{ plate?: boolean }} */ (JSON.parse(raw));
    return { plate: parsed.plate !== false };
  } catch {
    return fallback;
  }
}

/** @param {ViewPrefs} prefs */
function saveViewPrefs(prefs) {
  try {
    window.localStorage.setItem(VIEW_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // private-mode storage must never take the office down
  }
}

/**
 * @typedef {import("./scene/deskActivity.js").DeskActivityState} DeskActivityState
 * @typedef {import("./scene/idleMotion.js").IdleMotionState} IdleMotionState
 */

/**
 * @typedef {object} DeskState
 * @property {DeskActivityState} activity
 * @property {IdleMotionState} motion
 *
 * @typedef {object} ViewPrefs
 * @property {boolean} plate 名牌
 *
 * @typedef {object} RosterEmployeeData
 * @property {number} id
 * @property {string} name
 * @property {string} roleName
 * @property {RoleSnapshotData} roleSnapshot
 * @property {string} deskLabel
 * @property {string} groupName
 *
 * @typedef {{ employeeId: number, event: { type: string, [key: string]: unknown } }} RunEventData
 *
 * @typedef {object} RoleManifestData
 * @property {string} persona
 * @property {string[]} skills
 * @property {string[]} tools
 * @property {string[]} mcpServers
 * @property {string} engine
 * @property {string} model
 * @property {string} [provider] ticket 14: model-library provider key
 * @property {string} [reasoningEffort] ticket 14: selected reasoning level
 *
 * @typedef {object} RoleData
 * @property {number} id
 * @property {string} key
 * @property {string} name
 * @property {string} tagline
 * @property {RoleManifestData} manifest
 *
 * @typedef {object} RoleSnapshotData
 *   票 a01 v2: hiring pins versions, copies nothing — roleKey + skill hashes +
 *   the hire-time model choice. Display names / persona ride the role row.
 * @property {string} roleKey
 * @property {string[]} domains
 * @property {Record<string, string>} locks
 * @property {string} engine
 * @property {string} model
 * @property {string} [provider]
 * @property {string} [reasoningEffort]
 * @property {string[]} [tools]
 *
 * @typedef {object} DeskOccupantData
 * @property {number} id
 * @property {string} name
 * @property {number} roleId
 * @property {string} hiredAt
 * @property {string} roleName 票 a01: live role-row name
 * @property {RoleSnapshotData} roleSnapshot
 *
 * @typedef {object} DeskData
 * @property {number} id
 * @property {number} groupId
 * @property {string} label
 * @property {number} x
 * @property {number} y
 * @property {DeskOccupantData | null} occupant
 *
 * @typedef {object} TokenTotalData
 * @property {number} total
 * @property {boolean} measured false = 未计量（显示「未计量」而不是 0）
 *
 * @typedef {object} OfficeSnapshotData
 * @property {{ id: number, name: string, createdAt: string }[]} companies
 * @property {number} activeCompanyId
 * @property {{ id: number, companyId: number, name: string, workspaceRoot: string | null }[]} groups
 * @property {number | null} activeGroupId
 * @property {DeskData[]} desks
 * @property {Record<string, { running: number, review: number }>} taskCounts 票 08: 每公司活跃数（进行中/待验收）
 * @property {Record<string, TokenTotalData>} employeeTokens 票 12: 员工级 token 聚合（名牌数据源）
 * @property {Record<string, TokenTotalData>} companyTokens 票 12: 公司级 token 聚合（公司面板数据源）
 * @property {{ pid: number, startedAt: string, dataDir: string, dbPath: string }} host
 *
 * @typedef {object} HostStatusData
 * @property {string} state
 * @property {number} [pid]
 * @property {string} [startedAt]
 * @property {string} [dataDir]
 * @property {string} [dbPath]
 */
