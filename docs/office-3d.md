# 3D office scene

The main canvas is a real 3D dollhouse rendered in the renderer; there is no
pre-rendered image in the normal path.

## Pipeline

`office-scene.py` builds the design studio and exports `office.glb` to
`renderer/public/office/`. The room uses a full-height window wall, a fluted
materials library, two acoustic work zones, a coffee bar and a lounge. It uses
Y-up coordinates in Blender and Three.js, so the exporter sets `export_yup=False`.
Static parts are batched by zone and material. Each `Desk1_Furniture` through
`Desk8_Furniture` node can be hidden independently when a project has fewer bays.

From the repository root, with Blender available:

```bash
blender --background --python-exit-code 1 --python scripts/blender/office-scene.py
blender --background --python-exit-code 1 --python scripts/blender/office-scene.py -- --backdrop
npm run build:renderer
```

`--backdrop` renders the architecture to `renderer/public/office/backdrop.png`
for the DOM/SVG fallback. `--preview` exports the model and renders the furnished
room to `tmp/studio-preview.png`. Both images use the same architectural source.

## Live layers

- `Office3D.jsx` loads the model, lights the room and paints the monitor textures.
  The desk coordinates come from `navigation.js` and match the order of
  `DESK_SLOTS` in `src/host/store.mjs`. Keep the monitor surfaces aligned with the
  live `0.78 × 0.43` planes centred at `(x, 1.15, z - 0.125)`.
- `OfficeFloor.jsx` owns the projected click targets, keyboard interaction and
  empty-bay affordances. Its SVG art covers the WebGL fallback.
- `avatarRig.js` drives the employee poses and props. `avatarSculpt.js` models
  the wardrobe, face and hair. The saved appearance IDs live in `employeeLook.js`.

## Desk screens and idle states

`renderer/src/scene/deskScreen.js` is the single screen contract shared by the
Three.js textures, the 2D fallback and `data-screen` in e2e:

| desk state | screen |
| --- | --- |
| no occupant, or company duty phase `off` | pure black |
| occupied, not running (idle / phone / minesweeper / coffee) | Windows desktop (wallpaper + icons + taskbar) |
| programmer/tester working | code editor |
| PM working | office document / table |
| shell tool running | terminal |
| tests running / pass / fail | test runner / pass / fail console |

The off-duty phase is polled from the existing `schedule.get` IPC every second
(`App.jsx`), so the monitor follows the real duty runtime; it is not inferred
from timestamps in the view. The 3D planes and the 2D SVG fallback both consume
`screenForDesk()`, so an empty bay cannot show a “standby” picture.

## Idle animation

After 9s without a run (`idleMotion.js`) an occupied desk rolls one of three
slack states with `Math.random` (injectable in tests):

- `phone` — 12s seated, phone prop, slight lean/bob, Windows desktop.
- `minesweeper` — 12s seated, alternating hand taps, Windows desktop.
- `coffee` — 2.5s walk to the left-front espresso bar, 5s at the machine,
  2.5s walk back, 10s seated with a cup, then idle. A new idle cycle begins
  after the return; any real work event immediately pulls the employee back to
  the desk. The monitor stays on the Windows desktop for every coffee phase.

The 3D avatar adds legs (hidden while seated), a phone and a paper cup. The
walk is interpolated every frame from the state phase timestamps, so the
500ms React tick only changes posture/phase; it does not step the position.
Coffee starts beside the counter at `(-3.42, 4.92)`, clear of the counter
occlusion seen in the first pass.

## No text in the scene (ticket 18)

The office is read from people and screens, never from labels:

- the amenity tags (咖啡机 / 饮水机), the floating employee nameplate, the status
  light and the token badge are gone;
- the employee's name lives on a **physical desk plaque** painted into a canvas
  texture and placed on the desk top (the 名牌 preference shows/hides it);
- who is who comes from the person: hire (or edit) picks one of eight looks —
  skin, hair colour and silhouette, shirt, accessory, build — stored on the
  employee row (`employee.appearance`, NULL = the role's default face);
- the always-on status light is replaced by posture + monitor content;
- employee-level token totals moved to the 花名册 roster panel.

## The employee rig

`avatarRig.js` positions the body parts that `avatarSculpt.js` builds. Each of
the eight presets has a garment cut, hair silhouette and smaller details such
as cuffs, lapels or frames. The sculpt batches detail into joint-local meshes:

```
group (pelvis height)
├── hips
├── torsoPivot (lean)
│   ├── torso, shoulders, collar, tie
│   ├── headPivot → neck, head, ears, hair, glasses/headset/cap
│   └── armL/armR (shoulder pivot) → elbow → hand → cup/bottle/phone
└── legL/legR (hip pivot) → knee → shin + foot
```

The same joints drive the seated and walking poses. The seated rig brings the
hands to the keyboard and mouse, with the hips on the 0.58 m cushion and the
feet under the desk. The chair backs top out near 1.0 m to leave shoulders and
clothing visible. Drinks stay upright as the arms move, and the phone faces
the employee.

## Walking the aisles

`renderer/src/scene/navigation.js` owns the walkable graph: every bay exits
behind its chair, joins its row aisle (2.70 m behind the back row, 4.55 m in
front of the front row), crosses rows only through the 0.75 m column gaps
(x = ±2.3, 0), then steps into the coffee stand (-3.42, 4.95) or the water
cooler (-4.28, 2.70). `walkRouteFor()` returns the polyline and
`walkDurationMs()` the walk time at 1.55 m/s (clamped 1.3–3.6 s), so the state
machine and the renderer agree on when the walk ends. `test/navigation.test.mjs`
samples 120 points on all 16 routes and asserts none lands inside a desk
footprint or another chair — the "walk through a workstation" bug is now a
failing unit test, not just a screenshot.

## Viewport and inspection zoom

The room keeps the authored `640:440` composition but no longer caps at
`980px`:

```css
width: min(max(calc(100vw - 240px), 82vw), calc((100vh - 30px) * 640 / 440));
```

At 1280×800 the room is roughly `1038×714` (instead of the old `980×674`); at
1920×1080 it is `1474×1013`. The minimum `900×600` window still gets `727×499`,
and the zoom cluster clears the ⚙ settings button.

The camera is optical, not a CSS transform of the room:

- `100%` is the auto-fit view; `400%` is the inspection limit; buttons move by
  ×1.25. `−` is disabled at 100%.
- Wheel over the room zooms continuously around the pointer. The target shifts
  on the plane through the current target so the point under the cursor stays
  approximately fixed. Wheel outside the room is not captured.
- Above 100%, a left drag past 5px pan anywhere in the scene (including a desk
  or label). A drag swallows the following click; a normal click still hires
  or opens chat. Pan is disabled at 100%.
- The camera target is clamped to the room's usable furniture band
  (`x ±4.25`, `z 0.75–5.15`), so a fully zoomed view cannot slide into empty
  world space. A double click on the background, and the top-right “适应”
  button, reset to 100%.
- The zoom survives window resizes and company/project-group switches. It is
  session state, not a persisted preference; a fresh app launch starts at 100%.

DOM labels keep their readable font size; the invisible `.desk-hit` shell is a
clipped quad of the projected desk top, so it grows with the camera but does
not overlap the next bay (a plain bounding box made one label open another
desk at 400%). `Office3D` computes the label anchor, the projected quad and
the clip path in `projectDesks()`. When WebGL fails, the zoom controls are
hidden and wheel zoom is disabled with the static fallback.

E2E coverage lives in `scripts/e2e-08-runner.mjs`: 100/125/400%,
pointer-anchored wheel, wheel outside, drag+click threshold, 100% no-pan,
resize persistence, 1920/900 thresholds, 400% hit-ownership, and
company-switch retention. Human evidence lives in
`tmp/ui-shot/shots/16-zoom-*.png`.
