export type Ref = { kind: "skill" | "mcp" | "plugin" | "role"; id: string; version: string; sha256: string };
export type Outcome = { status: "pending" | "done" | "failed" | "skipped"; message: string };
export type InstallItem = Outcome & { ref: Ref };
export type Grant = { tools: string[]; required: boolean };
export type Value = { ref: Ref; grant?: Grant } | { enabled: true } | null;
export type Change = { slot: string; before: Value; after: Value };
export type Target = { key: string; skipped?: string[]; changes: (Change & Outcome)[] };
export type Batch = {
  id: string;
  time: number;
  items: InstallItem[];
  skipped?: string[];
  targets: Target[];
  state: "queued" | "running" | "paused" | "cancelled" | "done";
};
export type Summary = Pick<Batch, "id" | "time" | "state"> & {
  resources: number;
  roles: number;
  total: number;
  done: number;
  failed: number;
};
