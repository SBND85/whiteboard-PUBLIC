import {
  boundsIntersect,
  clone,
  distToSeg,
  edgePath,
  hitItem,
  itemBounds,
  resizeItem,
  screenToWorld,
  translateItem,
  unionBounds,
} from "./geometry.js";
import { PEN_DEFAULTS, cutStroke, penLook, smoothPoints, strokePathD } from "./ink.js";
import {
  alignItems,
  connectorGeometry,
  distributeItems,
  hiddenByCollapse,
  hitPolyline,
  isMindDescendant,
  layoutMindPositions,
  mindEdgeInto,
  snapOffset,
} from "./layout.js";
import { buildPdf, canvasToJpegBytes, canvasToPngBlob, downloadBytes, renderBoardCanvas } from "./export.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const PEN_TOOLS = ["ballpoint", "felt", "highlighter", "marker"];
const COLORS = ["#1d1c1a", "#d4523e", "#e08a2c", "#ffe14a", "#3c8d62", "#2f6f9f", "#6b5b95", "#c45b86", "#8a8175", "#ffffff"];

const GROUPS = [
  ["Move", [
    ["select", "Select"],
    ["pan", "Hand"],
  ]],
  ["Draw", [
    ["ballpoint", "Pen"],
    ["felt", "Felt"],
    ["highlighter", "Highlighter"],
    ["marker", "Marker"],
    ["eraser", "Eraser"],
    ["laser", "Laser"],
  ]],
  ["Add", [
    ["text", "Text"],
    ["sticky", "Sticky"],
    ["image", "Image"],
    ["rect", "Rectangle"],
    ["ellipse", "Ellipse"],
    ["line", "Line"],
    ["arrow", "Arrow"],
    ["connector", "Connect"],
    ["frame", "Frame"],
    ["mind", "Mind map"],
  ]],
];

const HINTS = {
  select: "Drag to select and move. Shift adds to the selection. Alt moves without snapping.",
  pan: "Drag the board. Scroll or pinch to zoom.",
  ballpoint: "A thin pen with a steady width.",
  felt: "A round felt tip.",
  highlighter: "A wide translucent highlighter. Text underneath stays readable.",
  marker: "A square marker tip.",
  eraser: "Cuts pen strokes. Stickies and shapes stay.",
  laser: "A pointer that is not saved. People on this board can see it.",
  text: "Click to place text.",
  sticky: "Place a sticky note. Dragging it brings it forward.",
  image: "Upload an image onto the board.",
  rect: "Drag to draw a rectangle.",
  ellipse: "Drag to draw an ellipse.",
  line: "Drag to draw a line.",
  arrow: "Drag to draw an arrow.",
  connector: "Connect two objects. The line follows them. Double-click to name it.",
  frame: "Drag to make a frame. Moving the frame moves what is inside.",
  mind: "Click empty space for a node. Click a node to add a child.",
};

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function round(n) {
  return Math.round(n * 100) / 100;
}

function readText(node) {
  return (node.innerText ?? node.textContent ?? "").replace(/\u00a0/g, " ");
}

function stickyFill(color) {
  return !color || color === "none" ? "#ffe38a" : color;
}

function cssEscape(value) {
  if (globalThis.CSS?.escape) return CSS.escape(value);
  return String(value).replace(/"/g, '\\"');
}

export function createBoardController(opts) {
  const doc = opts.document;
  const parent = opts.parent;
  const store = opts.store;
  const onError = opts.onError || (() => {});
  const onCursor = opts.onCursor || (() => {});
  const confirm = opts.confirm || (async () => true);

  const state = {
    tool: "select",
    pens: {
      ballpoint: { ...PEN_DEFAULTS.ballpoint },
      felt: { ...PEN_DEFAULTS.felt },
      highlighter: { ...PEN_DEFAULTS.highlighter },
      marker: { ...PEN_DEFAULTS.marker },
    },
    eraserSize: 18,
    fill: "#ffe38a",
    shapeSize: 3,
    font: 18,
    connectorRoute: "straight",
    connectorArrow: true,
    camera: { x: 40, y: 32, z: 1 },
    selected: new Set(),
    selectedEdges: new Set(),
    history: [],
    future: [],
    overrides: new Map(),
    pause: false,
    dirty: false,
    drag: null,
    editing: null,
    editBefore: null,
    editingEdge: null,
    live: null,
    eraserPoints: [],
    guides: [],
    dropTarget: null,
    cursors: [],
    laserTrail: [],
    laserFrame: 0,
    pointers: new Map(),
    pinch: null,
    space: false,
  };

  let items = new Map(store.getItems());
  let edges = new Map(store.getEdges());
  let idle = Promise.resolve();
  let saveTimer = 0;
  let cursorTimer = 0;

  const root = el(doc, "div", "board");
  const rail = el(doc, "div", "toolrail");
  const main = el(doc, "div", "board-main");
  const bar = el(doc, "div", "board-bar");
  const viewport = el(doc, "div", "viewport");
  const world = el(doc, "div", "world");
  const cursorLayer = el(doc, "div", "cursors");
  const marquee = el(doc, "div", "marquee");
  const status = el(doc, "div", "status");
  marquee.hidden = true;
  viewport.append(world, cursorLayer, marquee);
  main.append(bar, viewport, status);
  root.append(rail, main);
  parent.append(root);

  const toolButtons = new Map();
  for (const [group, tools] of GROUPS) {
    rail.append(el(doc, "div", "tool-group", group));
    for (const [id, label] of tools) {
      const btn = el(doc, "button", "tool", label);
      btn.type = "button";
      btn.dataset.tool = id;
      btn.title = HINTS[id] || label;
      btn.addEventListener("click", () => setTool(id));
      rail.append(btn);
      toolButtons.set(id, btn);
    }
  }

  const undoBtn = button("Undo", () => void undo());
  const redoBtn = button("Redo", () => void redo());
  const clearBtn = button("Clear", () => void clearAll());
  const helpBtn = button("Shortcuts", () => openHelp());
  const pngBtn = button("PNG", () => void exportPNG());
  const pdfBtn = button("PDF", () => void exportPDF());
  const zoomOut = button("Zoom out", () => zoomBy(1 / 1.15));
  const zoomLabel = el(doc, "span", "zoom-label", "100%");
  const zoomIn = button("Zoom in", () => zoomBy(1.15));
  const fitBtn = button("Fit", () => fit());

  const strokeRow = el(doc, "div", "swatches");
  const fillRow = el(doc, "div", "swatches");
  strokeRow.append(el(doc, "span", "swatch-label", "Color"));
  fillRow.append(el(doc, "span", "swatch-label", "Fill"));
  for (const color of COLORS) {
    strokeRow.append(swatch("stroke", color));
    fillRow.append(swatch("fill", color));
  }
  const none = el(doc, "button", "swatch swatch-none", "None");
  none.type = "button";
  none.dataset.which = "fill";
  none.dataset.color = "none";
  none.addEventListener("click", () => setFill("none"));
  fillRow.append(none);

  const sizeLabel = el(doc, "span", "swatch-label", "Size");
  const sizeInput = doc.createElement("input");
  sizeInput.type = "range";
  sizeInput.min = "1";
  sizeInput.max = "48";
  sizeInput.value = "4";
  sizeInput.className = "slider";
  sizeInput.setAttribute("aria-label", "Size");
  sizeInput.addEventListener("input", () => setSize(Number(sizeInput.value)));
  const opacityLabel = el(doc, "span", "swatch-label", "Opacity");
  const opacityInput = doc.createElement("input");
  opacityInput.type = "range";
  opacityInput.min = "15";
  opacityInput.max = "100";
  opacityInput.value = "100";
  opacityInput.className = "slider";
  opacityInput.setAttribute("aria-label", "Opacity");
  opacityInput.addEventListener("input", () => setOpacity(Number(opacityInput.value) / 100));

  const connectorBar = el(doc, "div", "subbar");
  connectorBar.append(toggle("Straight", () => { state.connectorRoute = "straight"; refreshChrome(); }, "route-straight"));
  connectorBar.append(toggle("Elbow", () => { state.connectorRoute = "elbow"; refreshChrome(); }, "route-elbow"));
  connectorBar.append(toggle("Arrow", () => { state.connectorArrow = true; refreshChrome(); }, "arrow-on"));
  connectorBar.append(toggle("Plain", () => { state.connectorArrow = false; refreshChrome(); }, "arrow-off"));

  const mindBar = el(doc, "div", "subbar");
  mindBar.append(button("Child", () => queueNode(addChild)));
  mindBar.append(button("Sibling", () => queueNode(addSibling)));
  mindBar.append(button("Parent", () => queueNode(addParentNode)));
  mindBar.append(button("Fold", () => queueNode(toggleCollapse)));
  mindBar.append(button("Tidy", () => void track(autoLayout())));

  const alignBar = el(doc, "div", "subbar");
  for (const [mode, label] of [["left", "Left"], ["hcenter", "Center"], ["right", "Right"], ["top", "Top"], ["vcenter", "Middle"], ["bottom", "Bottom"]]) {
    alignBar.append(button(label, () => void align(mode)));
  }
  alignBar.append(button("Space H", () => void distribute("x")));
  alignBar.append(button("Space V", () => void distribute("y")));
  alignBar.append(button("Front", () => void restack(1)));
  alignBar.append(button("Back", () => void restack(-1)));

  bar.append(undoBtn, redoBtn, clearBtn, helpBtn, pngBtn, pdfBtn, strokeRow, fillRow, sizeLabel, sizeInput, opacityLabel, opacityInput, connectorBar, mindBar, alignBar, zoomOut, zoomLabel, zoomIn, fitBtn);

  const fileInput = el(doc, "input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.hidden = true;
  root.append(fileInput);
  let imageAt = null;
  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = "";
    if (file) void track(placeImage(file));
  });

  const help = doc.createElement("dialog");
  help.className = "modal help-dialog";
  help.innerHTML = `<div class="modal-body"><h2>Shortcuts</h2><ul class="setup-list">
    <li>V select, H hand, 1 pen, 2 felt, 3 highlighter, 4 marker, E eraser, 6 laser</li>
    <li>T text, S sticky, I image, R rectangle, O ellipse, L line, A arrow, C connect, G frame, M mind map</li>
    <li>Ctrl+Z undo, Ctrl+Shift+Z redo, Delete remove, Ctrl+D duplicate, Ctrl+A select all</li>
    <li>With a node selected: Tab child, Enter sibling, Ctrl+Shift+L tidy layout</li>
    <li>Hold Alt while moving to skip snapping and reparenting.</li>
  </ul><div class="modal-actions"><button type="button" class="btn">Close</button></div></div>`;
  help.querySelector("button").addEventListener("click", () => help.close());
  root.append(help);

  const unsub = store.subscribe(() => {
    if (state.pause || state.editing || state.editingEdge) {
      state.dirty = true;
      return;
    }
    pull();
    render();
  });

  const abort = new doc.defaultView.AbortController();
  const listen = { signal: abort.signal };
  viewport.addEventListener("pointerdown", onPointerDown, listen);
  viewport.addEventListener("wheel", onWheel, { ...listen, passive: false });
  viewport.addEventListener("dblclick", onDoubleClick, listen);
  viewport.addEventListener("contextmenu", (ev) => ev.preventDefault(), listen);
  doc.addEventListener("pointermove", onPointerMove, listen);
  doc.addEventListener("pointerup", onPointerUp, listen);
  doc.addEventListener("pointercancel", onPointerUp, listen);
  doc.addEventListener("keydown", onKeyDown, listen);
  doc.addEventListener("keyup", onKeyUp, listen);

  applyCamera();
  render();
  refreshChrome();

  function button(label, onClick) {
    const btn = el(doc, "button", "bar-btn", label);
    btn.type = "button";
    btn.addEventListener("click", onClick);
    return btn;
  }

  function toggle(label, onClick, key) {
    const btn = button(label, onClick);
    btn.dataset.mode = key;
    return btn;
  }

  function swatch(which, color) {
    const btn = el(doc, "button", "swatch");
    btn.type = "button";
    btn.dataset.which = which;
    btn.dataset.color = color;
    btn.style.background = color;
    btn.title = color;
    btn.addEventListener("click", () => {
      if (which === "stroke") void setStroke(color);
      else void setFill(color);
    });
    return btn;
  }

  function track(promise) {
    idle = idle.then(() => promise, () => promise);
    return promise;
  }

  function pull() {
    items = new Map(store.getItems());
    edges = new Map(store.getEdges());
    for (const id of [...state.selected]) if (!items.has(id)) state.selected.delete(id);
    for (const id of [...state.selectedEdges]) if (!edges.has(id)) state.selectedEdges.delete(id);
  }

  function viewOf(item) {
    return state.overrides.get(item.id) || item;
  }

  function visibleItems() {
    return [...items.values()].map(viewOf).filter((item) => !item.hidden && !hiddenByCollapse(items, edges.values(), item.id));
  }

  function setTool(tool) {
    state.tool = tool === "pen" ? "ballpoint" : tool;
    refreshChrome();
    status.textContent = HINTS[state.tool] || "";
  }

  function activePen() {
    return PEN_TOOLS.includes(state.tool) ? state.pens[state.tool] : null;
  }

  async function setStroke(color) {
    const pen = activePen();
    if (pen) pen.color = color;
    await paintSelection({ color });
    refreshChrome();
  }

  async function setFill(color) {
    state.fill = color;
    await paintSelection({ fill: color });
    refreshChrome();
  }

  function setSize(size) {
    if (state.tool === "eraser") state.eraserSize = size;
    else if (activePen()) activePen().size = size;
    else state.shapeSize = size;
    refreshChrome();
  }

  function setOpacity(opacity) {
    const pen = activePen();
    if (pen) pen.opacity = opacity;
    void paintSelection(pen ? { opacity } : {});
    refreshChrome();
  }

  async function paintSelection(partial) {
    if (!state.selected.size && !state.selectedEdges.size) return;
    const ops = [];
    for (const id of state.selected) {
      const item = items.get(id);
      if (!item) continue;
      const after = { ...clone(item) };
      if (partial.color && item.type !== "image" && item.type !== "frame") after.color = partial.color;
      if (partial.fill && ["sticky", "node", "shape", "frame"].includes(item.type)) after.fill = partial.fill;
      if (partial.opacity != null && item.type === "stroke") after.opacity = partial.opacity;
      if (JSON.stringify(after) !== JSON.stringify(item)) ops.push({ coll: "items", id, before: clone(item), after });
    }
    for (const id of state.selectedEdges) {
      const edge = edges.get(id);
      if (!edge || !partial.color) continue;
      ops.push({ coll: "edges", id, before: clone(edge), after: { ...edge, color: partial.color } });
    }
    if (ops.length) {
      await track(commit(ops));
      if (state.dirty || state.editing || state.editingEdge) {
        state.dirty = false;
        pull();
      }
    }
  }

  function refreshChrome() {
    for (const [id, btn] of toolButtons) btn.setAttribute("aria-pressed", id === state.tool ? "true" : "false");
    const pen = activePen();
    const stroke = pen ? pen.color : "#1d1c1a";
    for (const btn of root.querySelectorAll(".swatch")) {
      const on = btn.dataset.which === "stroke" ? btn.dataset.color === stroke : btn.dataset.color === state.fill;
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
    sizeInput.value = String(state.tool === "eraser" ? state.eraserSize : pen ? pen.size : state.shapeSize);
    opacityInput.value = String(Math.round((pen ? pen.opacity : 1) * 100));
    opacityInput.parentElement && (opacityLabel.hidden = opacityInput.hidden = !pen);
    connectorBar.hidden = state.tool !== "connector";
    const nodeSelected = [...state.selected].some((id) => items.get(id)?.type === "node");
    mindBar.hidden = !nodeSelected;
    alignBar.hidden = state.selected.size < 1;
    for (const btn of connectorBar.querySelectorAll("button")) {
      const mode = btn.dataset.mode;
      const on = (mode === "route-straight" && state.connectorRoute === "straight")
        || (mode === "route-elbow" && state.connectorRoute === "elbow")
        || (mode === "arrow-on" && state.connectorArrow)
        || (mode === "arrow-off" && !state.connectorArrow);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
    undoBtn.disabled = state.history.length === 0;
    redoBtn.disabled = state.future.length === 0;
    zoomLabel.textContent = `${Math.round(state.camera.z * 100)}%`;
    viewport.dataset.tool = state.tool;
    if (!state.drag) status.textContent = HINTS[state.tool] || "";
  }

  function applyCamera() {
    world.style.transform = `translate(${state.camera.x}px, ${state.camera.y}px) scale(${state.camera.z})`;
    world.style.setProperty("--z", String(state.camera.z));
    viewport.style.backgroundPosition = `${state.camera.x}px ${state.camera.y}px`;
    viewport.style.backgroundSize = `${28 * state.camera.z}px ${28 * state.camera.z}px`;
    renderCursors();
    refreshChrome();
  }

  function eventLocal(ev) {
    const rect = viewport.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  function eventWorld(ev) {
    return screenToWorld(eventLocal(ev).x, eventLocal(ev).y, state.camera);
  }

  function hitAt(x, y, ignore = new Set()) {
    const list = visibleItems().filter((item) => !ignore.has(item.id));
    const pad = 8 / state.camera.z;
    const ordered = list.filter((item) => item.type !== "frame").sort((a, b) => (b.z || 0) - (a.z || 0));
    for (const item of ordered) if (hitItem(item, x, y, pad)) return item;
    const frames = list.filter((item) => item.type === "frame").sort((a, b) => (b.z || 0) - (a.z || 0));
    for (const item of frames) if (hitItem(item, x, y, pad)) return item;
    return null;
  }

  function hitEdgeAt(x, y) {
    const pad = 8 / state.camera.z;
    for (const edge of edges.values()) {
      const from = items.get(edge.from);
      const to = items.get(edge.to);
      if (!from || !to) continue;
      if (hiddenByCollapse(items, edges.values(), from.id) || hiddenByCollapse(items, edges.values(), to.id)) continue;
      if ((edge.kind || "mind") === "connector") {
        const geometry = connectorGeometry(viewOf(from), viewOf(to), edge.route || "straight");
        if (hitPolyline(geometry.points, x, y, pad)) return edge;
      } else if (distToSeg(x, y, itemBounds(from).x + itemBounds(from).w, itemBounds(from).y + itemBounds(from).h / 2, itemBounds(to).x, itemBounds(to).y + itemBounds(to).h / 2) <= pad) {
        return edge;
      }
    }
    return null;
  }

  async function commit(ops) {
    if (!ops.length) return;
    state.history.push({ ops: clone(ops) });
    if (state.history.length > 80) state.history.shift();
    state.future = [];
    refreshChrome();
    try {
      await store.apply(ops.map((op) => ({ coll: op.coll, id: op.id, data: op.after })));
    } catch (err) {
      state.history.pop();
      refreshChrome();
      onError(err);
      throw err;
    }
  }

  async function undo() {
    const entry = state.history.pop();
    if (!entry) return;
    try {
      await store.apply(entry.ops.map((op) => ({ coll: op.coll, id: op.id, data: op.before })));
      state.future.push(entry);
    } catch (err) {
      state.history.push(entry);
      onError(err);
    }
    refreshChrome();
  }

  async function redo() {
    const entry = state.future.pop();
    if (!entry) return;
    try {
      await store.apply(entry.ops.map((op) => ({ coll: op.coll, id: op.id, data: op.after })));
      state.history.push(entry);
    } catch (err) {
      state.future.push(entry);
      onError(err);
    }
    refreshChrome();
  }

  async function clearAll() {
    if (!items.size && !edges.size) return;
    const ok = await confirm("Clear every drawing and node on this board? People who have it open will see it cleared too.");
    if (!ok) return;
    const ops = [];
    for (const item of items.values()) ops.push({ coll: "items", id: item.id, before: clone(item), after: null });
    for (const edge of edges.values()) ops.push({ coll: "edges", id: edge.id, before: clone(edge), after: null });
    state.selected.clear();
    state.selectedEdges.clear();
    await commit(ops);
  }

  function zoomBy(factor) {
    const rect = viewport.getBoundingClientRect();
    zoomAt({ x: rect.width / 2, y: rect.height / 2 }, factor);
  }

  function zoomAt(screen, factor) {
    const worldPt = screenToWorld(screen.x, screen.y, state.camera);
    const z = Math.max(0.2, Math.min(4, state.camera.z * factor));
    state.camera = { z, x: screen.x - worldPt.x * z, y: screen.y - worldPt.y * z };
    applyCamera();
  }

  function fit() {
    const bounds = unionBounds(visibleItems());
    const rect = viewport.getBoundingClientRect();
    if (!bounds || rect.width < 20 || rect.height < 20) {
      state.camera = { x: 40, y: 32, z: 1 };
      applyCamera();
      return;
    }
    const pad = 64;
    const z = Math.max(0.2, Math.min(2.5, Math.min((rect.width - pad) / bounds.w, (rect.height - pad) / bounds.h)));
    state.camera = {
      z,
      x: (rect.width - bounds.w * z) / 2 - bounds.x * z,
      y: (rect.height - bounds.h * z) / 2 - bounds.y * z,
    };
    applyCamera();
  }

  function onWheel(ev) {
    ev.preventDefault();
    const local = eventLocal(ev);
    zoomAt(local, ev.deltaY < 0 ? 1.08 : 1 / 1.08);
  }

  function typingTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
  }

  function onKeyDown(ev) {
    if (ev.code === "Space" && !typingTarget(ev.target)) {
      state.space = true;
      ev.preventDefault();
    }
    if (typingTarget(ev.target)) return;
    const key = ev.key.toLowerCase();
    const mod = ev.metaKey || ev.ctrlKey;
    if (mod && key === "z") {
      ev.preventDefault();
      void (ev.shiftKey ? redo() : undo());
      return;
    }
    if (mod && key === "y") {
      ev.preventDefault();
      void redo();
      return;
    }
    if (mod && key === "d") {
      ev.preventDefault();
      void duplicateSelection();
      return;
    }
    if (mod && key === "a") {
      ev.preventDefault();
      state.selected = new Set(visibleItems().map((item) => item.id));
      render();
      return;
    }
    if (mod && ev.shiftKey && key === "l") {
      ev.preventDefault();
      void autoLayout();
      return;
    }
    if (ev.key === "Delete" || ev.key === "Backspace") {
      ev.preventDefault();
      void deleteSelection();
      return;
    }
    const node = singleNode();
    if (node && ev.key === "Tab") {
      ev.preventDefault();
      void addChild(node);
      return;
    }
    if (node && ev.key === "Enter") {
      ev.preventDefault();
      void addSibling(node);
      return;
    }
    const shortcut = {
      v: "select", h: "pan", "1": "ballpoint", "2": "felt", "3": "highlighter", "4": "marker",
      e: "eraser", "6": "laser", t: "text", s: "sticky", i: "image", r: "rect", o: "ellipse",
      l: "line", a: "arrow", c: "connector", g: "frame", m: "mind",
    };
    if (!mod && shortcut[key]) setTool(shortcut[key]);
  }

  function onKeyUp(ev) {
    if (ev.code === "Space") state.space = false;
  }

  function onPointerDown(ev) {
    if (ev.button === 2) return;
    reportCursor(eventWorld(ev));
    state.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (state.pointers.size >= 2) {
      startPinch();
      return;
    }
    const collapse = ev.target.closest?.("[data-collapse]");
    if (collapse) {
      const node = items.get(collapse.dataset.collapse);
      if (node) void track(toggleCollapse(node));
      return;
    }
    const label = ev.target.closest?.("[data-edge]");
    if (label && state.tool === "select") {
      state.selected.clear();
      state.selectedEdges = new Set([label.dataset.edge]);
      render();
      return;
    }
    try { viewport.setPointerCapture(ev.pointerId); } catch { /* jsdom */ }
    const worldPt = eventWorld(ev);
    if (ev.button === 1 || state.tool === "pan" || state.space) {
      state.drag = { mode: "pan", sx: ev.clientX, sy: ev.clientY, cx: state.camera.x, cy: state.camera.y };
      return;
    }
    const handle = ev.target.closest?.("[data-handle]");
    if (handle && state.tool === "select") {
      const id = [...state.selected][0];
      const item = items.get(id);
      if (!item) return;
      state.pause = true;
      state.drag = { mode: "resize", handle: handle.dataset.handle, id, before: clone(item) };
      return;
    }
    if (state.tool === "laser") {
      state.drag = { mode: "laser" };
      pushLaser(worldPt);
      return;
    }
    if (PEN_TOOLS.includes(state.tool)) {
      state.pause = true;
      const pen = state.pens[state.tool];
      state.live = { points: [[worldPt.x, worldPt.y]], color: pen.color, size: pen.size, opacity: pen.opacity, pen: state.tool };
      state.drag = { mode: "pen" };
      render();
      return;
    }
    if (state.tool === "eraser") {
      state.pause = true;
      state.eraserPoints = [[worldPt.x, worldPt.y]];
      state.drag = { mode: "eraser" };
      render();
      return;
    }
    if (state.tool === "text" || state.tool === "sticky") {
      void track(placeBlock(state.tool, worldPt));
      return;
    }
    if (state.tool === "image") {
      imageAt = worldPt;
      fileInput.click();
      return;
    }
    if (state.tool === "mind") {
      void track(placeMind(worldPt));
      return;
    }
    if (state.tool === "connector") {
      const hit = hitAt(worldPt.x, worldPt.y);
      if (!hit) return;
      state.drag = { mode: "connector", fromId: hit.id };
      state.live = { x: worldPt.x, y: worldPt.y };
      render();
      return;
    }
    if (["rect", "ellipse", "line", "arrow", "frame"].includes(state.tool)) {
      state.pause = true;
      state.drag = { mode: "shape", kind: state.tool, x: worldPt.x, y: worldPt.y };
      return;
    }
    if (state.tool === "select") {
      const hit = hitAt(worldPt.x, worldPt.y);
      if (hit) {
        if (ev.shiftKey) {
          if (state.selected.has(hit.id)) state.selected.delete(hit.id);
          else state.selected.add(hit.id);
        } else if (!state.selected.has(hit.id)) {
          state.selected = new Set([hit.id]);
        }
        state.selectedEdges.clear();
        const originals = new Map();
        for (const id of state.selected) {
          const item = items.get(id);
          if (item) originals.set(id, clone(item));
        }
        absorbFrames(originals);
        state.pause = true;
        state.drag = { mode: "move", x: worldPt.x, y: worldPt.y, originals, moved: false };
        render();
        return;
      }
      const edge = hitEdgeAt(worldPt.x, worldPt.y);
      if (edge) {
        state.selected.clear();
        state.selectedEdges = new Set([edge.id]);
        render();
        return;
      }
      if (!ev.shiftKey) {
        state.selected.clear();
        state.selectedEdges.clear();
      }
      const local = eventLocal(ev);
      state.drag = { mode: "marquee", x: local.x, y: local.y, cx: local.x, cy: local.y, shift: ev.shiftKey };
      marquee.hidden = false;
      render();
    }
  }

  function onPointerMove(ev) {
    const worldPt = eventWorld(ev);
    reportCursor(worldPt);
    if (state.pointers.has(ev.pointerId) || state.drag) state.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (state.pinch && state.pointers.size >= 2) {
      movePinch();
      return;
    }
    if (!state.drag) return;
    if (state.drag.mode === "pan") {
      state.camera.x = state.drag.cx + (ev.clientX - state.drag.sx);
      state.camera.y = state.drag.cy + (ev.clientY - state.drag.sy);
      applyCamera();
      return;
    }
    if (state.drag.mode === "laser") {
      pushLaser(worldPt);
      return;
    }
    if (state.drag.mode === "pen" && state.live) {
      const pts = state.live.points;
      const last = pts[pts.length - 1];
      if (Math.hypot(worldPt.x - last[0], worldPt.y - last[1]) >= 0.8 / state.camera.z) {
        pts.push([worldPt.x, worldPt.y]);
        render();
      }
      return;
    }
    if (state.drag.mode === "eraser") {
      state.eraserPoints.push([worldPt.x, worldPt.y]);
      render();
      return;
    }
    if (state.drag.mode === "connector") {
      state.live = { x: worldPt.x, y: worldPt.y };
      render();
      return;
    }
    if (state.drag.mode === "move") {
      let dx = worldPt.x - state.drag.x;
      let dy = worldPt.y - state.drag.y;
      if (Math.hypot(dx, dy) > 0.8 / state.camera.z) state.drag.moved = true;
      const preview = [...state.drag.originals.values()].map((item) => translateItem(item, dx, dy));
      const bounds = unionBounds(preview);
      const others = [...items.values()].filter((item) => !state.drag.originals.has(item.id)).map(itemBounds);
      state.guides = [];
      if (!ev.altKey && bounds) {
        const snap = snapOffset(bounds, others, 8 / state.camera.z);
        dx += snap.dx;
        dy += snap.dy;
        state.guides = snap.guides;
      }
      state.overrides.clear();
      for (const [id, original] of state.drag.originals) state.overrides.set(id, translateItem(original, dx, dy));
      const only = state.drag.originals.size === 1 ? [...state.drag.originals.values()][0] : null;
      const hit = ev.altKey ? null : hitAt(worldPt.x, worldPt.y, new Set(state.drag.originals.keys()));
      state.dropTarget = only && only.type === "node" && hit && hit.type === "node"
        && !isMindDescendant(edges.values(), only.id, hit.id) ? hit.id : null;
      render();
      return;
    }
    if (state.drag.mode === "resize") {
      state.overrides.set(state.drag.id, resizeItem(state.drag.before, state.drag.handle, worldPt.x, worldPt.y));
      render();
      return;
    }
    if (state.drag.mode === "shape") {
      state.live = {
        id: "live",
        type: state.drag.kind === "frame" ? "frame" : "shape",
        kind: state.drag.kind,
        x: state.drag.x,
        y: state.drag.y,
        w: worldPt.x - state.drag.x,
        h: worldPt.y - state.drag.y,
        color: activePen()?.color || "#1d1c1a",
        fill: state.drag.kind === "frame" ? "none" : state.fill,
        size: state.shapeSize,
        text: state.drag.kind === "frame" ? "Frame" : "",
        z: Number.MAX_SAFE_INTEGER,
      };
      render();
      return;
    }
    if (state.drag.mode === "marquee") {
      const local = eventLocal(ev);
      const x = Math.min(state.drag.x, local.x);
      const y = Math.min(state.drag.y, local.y);
      marquee.style.left = `${x}px`;
      marquee.style.top = `${y}px`;
      marquee.style.width = `${Math.abs(local.x - state.drag.x)}px`;
      marquee.style.height = `${Math.abs(local.y - state.drag.y)}px`;
      state.drag.cx = local.x;
      state.drag.cy = local.y;
    }
  }

  function onPointerUp(ev) {
    state.pointers.delete(ev.pointerId);
    if (state.pointers.size < 2) state.pinch = null;
    const drag = state.drag;
    if (!drag) return;
    state.drag = null;
    void track(finishDrag(drag, eventWorld(ev), ev.altKey));
  }

  async function finishDrag(drag, worldPt, alt) {
    try {
      if (drag.mode === "pen" && state.live) {
        const penName = state.live.pen || "ballpoint";
        const style = state.pens[penName] || PEN_DEFAULTS.ballpoint;
        const points = smoothPoints(state.live.points);
        const last = points[points.length - 1];
        if (last && Math.hypot(worldPt.x - last[0], worldPt.y - last[1]) > 0.6) points.push([worldPt.x, worldPt.y]);
        state.live = null;
        if (points.length >= 2) {
          const item = {
            id: newId(),
            type: "stroke",
            pen: penName,
            points: points.map((point) => [round(point[0]), round(point[1])]),
            color: style.color,
            size: style.size,
            opacity: style.opacity,
            z: Date.now(),
          };
          await commit([{ coll: "items", id: item.id, before: null, after: item }]);
        }
      } else if (drag.mode === "eraser") {
        const radius = state.eraserSize / state.camera.z;
        const ops = [];
        for (const item of items.values()) {
          if (item.type !== "stroke") continue;
          const runs = cutStroke(item.points, state.eraserPoints, radius);
          if (runs == null) continue;
          ops.push({ coll: "items", id: item.id, before: clone(item), after: null });
          runs.forEach((run) => {
            const id = newId();
            ops.push({
              coll: "items",
              id,
              before: null,
              after: { ...clone(item), id, points: run.map((point) => [round(point[0]), round(point[1])]), z: item.z },
            });
          });
        }
        state.eraserPoints = [];
        if (ops.length) await commit(ops);
      } else if (drag.mode === "shape" && state.live) {
        const live = state.live;
        state.live = null;
        if (Math.hypot(live.w, live.h) >= 3 / state.camera.z) {
          let x = live.x;
          let y = live.y;
          let w = live.w;
          let h = live.h;
          if (live.type !== "shape" || live.kind === "rect" || live.kind === "ellipse" || live.type === "frame") {
            if (w < 0) { x += w; w = -w; }
            if (h < 0) { y += h; h = -h; }
          }
          const item = live.type === "frame"
            ? { id: newId(), type: "frame", x: round(x), y: round(y), w: round(Math.max(w, 80)), h: round(Math.max(h, 64)), text: "Frame", z: 1 }
            : {
              id: newId(), type: "shape", kind: live.kind, x: round(x), y: round(y), w: round(w), h: round(h),
              color: "#1d1c1a", fill: state.fill, size: state.shapeSize, z: Date.now(),
            };
          await commit([{ coll: "items", id: item.id, before: null, after: item }]);
          state.selected = new Set([item.id]);
        }
      } else if (drag.mode === "connector") {
        const hit = hitAt(worldPt.x, worldPt.y);
        state.live = null;
        if (hit && hit.id !== drag.fromId) {
          const edge = {
            id: newId(),
            from: drag.fromId,
            to: hit.id,
            kind: "connector",
            route: state.connectorRoute,
            arrow: state.connectorArrow,
            label: "",
            color: "#5c564e",
          };
          state.selectedEdges = new Set([edge.id]);
          state.selected.clear();
          await commit([{ coll: "edges", id: edge.id, before: null, after: edge }]);
        }
      } else if (drag.mode === "move" && drag.moved) {
        const only = drag.originals.size === 1 ? [...drag.originals.values()][0] : null;
        const dropHit = alt || !only || only.type !== "node" ? null : hitAt(worldPt.x, worldPt.y, new Set(drag.originals.keys()));
        const dropId = dropHit && dropHit.type === "node" && !isMindDescendant(edges.values(), only.id, dropHit.id) ? dropHit.id : null;
        if (dropId) {
          state.overrides.clear();
          await reparentNode(only.id, dropId);
        } else {
          const ops = [];
          let z = Math.max(0, ...[...items.values()].map((item) => item.z || 0));
          for (const [id, before] of drag.originals) {
            let after = state.overrides.get(id);
            if (!after) continue;
            if (before.type === "sticky") {
              z += 1;
              after = { ...after, z };
            }
            ops.push({ coll: "items", id, before, after });
          }
          state.overrides.clear();
          if (ops.length) await commit(ops);
        }
      } else if (drag.mode === "resize") {
        const after = state.overrides.get(drag.id);
        state.overrides.clear();
        if (after) await commit([{ coll: "items", id: drag.id, before: drag.before, after }]);
      } else if (drag.mode === "marquee") {
        marquee.hidden = true;
        const rect = worldRect(Math.min(drag.x, drag.cx), Math.min(drag.y, drag.cy), Math.abs(drag.cx - drag.x), Math.abs(drag.cy - drag.y));
        const next = drag.shift ? new Set(state.selected) : new Set();
        if (rect.w > 2 || rect.h > 2) {
          for (const item of visibleItems()) if (boundsIntersect(itemBounds(item), rect)) next.add(item.id);
        }
        state.selected = next;
      }
    } catch {
      /* commit already reported */
    } finally {
      state.live = null;
      state.overrides.clear();
      state.eraserPoints = [];
      state.guides = [];
      state.dropTarget = null;
      state.pause = false;
      marquee.hidden = true;
      if (state.dirty) {
        state.dirty = false;
        pull();
      }
      render();
    }
  }

  function worldRect(x, y, w, h) {
    const a = screenToWorld(x, y, state.camera);
    const b = screenToWorld(x + w, y + h, state.camera);
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
  }

  function absorbFrames(originals) {
    const all = [...items.values()];
    let grew = true;
    while (grew) {
      grew = false;
      for (const item of [...originals.values()]) {
        if (item.type !== "frame") continue;
        for (const child of all) {
          if (originals.has(child.id) || child.id === item.id) continue;
          const bounds = itemBounds(child);
          const center = { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 };
          const frame = itemBounds(item);
          if (center.x >= frame.x && center.x <= frame.x + frame.w && center.y >= frame.y && center.y <= frame.y + frame.h) {
            originals.set(child.id, clone(child));
            grew = true;
          }
        }
      }
    }
  }

  async function placeBlock(kind, worldPt) {
    const stack = kind === "sticky" ? [...items.values()].filter((item) => item.type === "sticky").length : 0;
    const item = {
      id: newId(),
      type: kind,
      x: round(worldPt.x + (kind === "sticky" ? (stack % 4) * 14 : 0)),
      y: round(worldPt.y + (kind === "sticky" ? (stack % 4) * 14 : 0)),
      w: kind === "sticky" ? 200 : 220,
      h: kind === "sticky" ? 150 : 72,
      text: "",
      color: "#1d1c1a",
      fill: stickyFill(state.fill),
      size: state.font,
      z: Date.now(),
    };
    await commit([{ coll: "items", id: item.id, before: null, after: item }]);
    state.selected = new Set([item.id]);
    beginEdit(item.id);
  }

  async function placeMind(worldPt) {
    const hit = hitAt(worldPt.x, worldPt.y);
    if (hit && hit.type === "node") {
      await addChild(hit);
      return;
    }
    const item = nodeAt(round(worldPt.x), round(worldPt.y), "New node");
    await commit([{ coll: "items", id: item.id, before: null, after: item }]);
    state.selected = new Set([item.id]);
    render();
  }

  function nodeAt(x, y, text) {
    return {
      id: newId(),
      type: "node",
      x, y,
      w: 168,
      h: 56,
      text,
      color: "#1d1c1a",
      fill: stickyFill(state.fill),
      size: state.font,
      z: Date.now(),
      collapsed: false,
    };
  }

  function singleNode() {
    if (state.selected.size !== 1) return null;
    const item = items.get([...state.selected][0]);
    return item?.type === "node" ? item : null;
  }

  function withNode(fn) {
    const node = singleNode();
    if (node) return fn(node);
    return undefined;
  }

  function queueNode(fn) {
    const job = withNode(fn);
    if (!job) return;
    void track(Promise.resolve(job).catch((err) => {
      console.error(err);
      onError(err);
    }));
  }

  async function addChild(parent) {
    const siblings = [...edges.values()].filter((edge) => (edge.kind || "mind") === "mind" && edge.from === parent.id);
    const child = nodeAt(round(parent.x + parent.w + 80), round(parent.y + siblings.length * 76), "Child");
    child.fill = parent.fill || child.fill;
    const edge = { id: newId(), from: parent.id, to: child.id, kind: "mind", route: "curve", label: "", color: "#8d877c", arrow: false };
    await commit([
      { coll: "items", id: child.id, before: null, after: child },
      { coll: "edges", id: edge.id, before: null, after: edge },
    ]);
    state.selected = new Set([child.id]);
    render();
  }

  async function addSibling(node) {
    const incoming = mindEdgeInto(edges.values(), node.id);
    if (!incoming) {
      const item = nodeAt(round(node.x), round(node.y + node.h + 28), "New node");
      await commit([{ coll: "items", id: item.id, before: null, after: item }]);
      state.selected = new Set([item.id]);
      return;
    }
    const parent = items.get(incoming.from);
    if (parent) await addChild(parent);
  }

  async function addParentNode(node) {
    const parent = nodeAt(round(node.x - 230), round(node.y), "Parent");
    parent.fill = node.fill || parent.fill;
    const old = mindEdgeInto(edges.values(), node.id);
    const link = { id: newId(), from: parent.id, to: node.id, kind: "mind", route: "curve", label: "", color: "#8d877c", arrow: false };
    const ops = [
      { coll: "items", id: parent.id, before: null, after: parent },
      { coll: "edges", id: link.id, before: null, after: link },
    ];
    if (old) ops.push({ coll: "edges", id: old.id, before: clone(old), after: { ...old, to: parent.id } });
    await commit(ops);
    state.selected = new Set([parent.id]);
  }

  async function toggleCollapse(node) {
    await commit([{ coll: "items", id: node.id, before: clone(node), after: { ...node, collapsed: !node.collapsed } }]);
  }

  async function reparentNode(nodeId, parentId) {
    const node = items.get(nodeId);
    const parent = items.get(parentId);
    if (!node || !parent) return;
    const old = mindEdgeInto(edges.values(), nodeId);
    if (old && old.from === parentId) return;
    const siblings = [...edges.values()].filter((edge) => (edge.kind || "mind") === "mind" && edge.from === parentId && edge.to !== nodeId);
    const moved = { ...node, x: round(parent.x + parent.w + 80), y: round(parent.y + siblings.length * 76) };
    const edge = { id: newId(), from: parentId, to: nodeId, kind: "mind", route: "curve", label: "", color: "#8d877c", arrow: false };
    const ops = [
      { coll: "items", id: nodeId, before: clone(node), after: moved },
      { coll: "edges", id: edge.id, before: null, after: edge },
    ];
    if (old) ops.push({ coll: "edges", id: old.id, before: clone(old), after: null });
    await commit(ops);
    state.selected = new Set([nodeId]);
  }

  async function autoLayout() {
    const positions = layoutMindPositions([...items.values()], [...edges.values()]);
    const ops = [];
    for (const [id, pos] of positions) {
      const node = items.get(id);
      if (!node) continue;
      if (Math.abs(node.x - pos.x) < 0.5 && Math.abs(node.y - pos.y) < 0.5) continue;
      ops.push({ coll: "items", id, before: clone(node), after: { ...node, x: round(pos.x), y: round(pos.y) } });
    }
    if (ops.length) await commit(ops);
  }

  async function align(mode) {
    const selected = [...state.selected].map((id) => items.get(id)).filter(Boolean);
    const next = alignItems(selected, mode);
    const ops = selected.map((item, index) => ({ coll: "items", id: item.id, before: clone(item), after: next[index] }))
      .filter((op) => op.before.x !== op.after.x || op.before.y !== op.after.y);
    if (ops.length) await commit(ops);
  }

  async function distribute(axis) {
    const selected = [...state.selected].map((id) => items.get(id)).filter(Boolean);
    const next = distributeItems(selected, axis);
    const ops = [];
    for (const after of next) {
      const before = items.get(after.id);
      if (before && (before.x !== after.x || before.y !== after.y)) ops.push({ coll: "items", id: after.id, before: clone(before), after });
    }
    if (ops.length) await commit(ops);
  }

  async function restack(dir) {
    const selected = [...state.selected].map((id) => items.get(id)).filter(Boolean);
    if (!selected.length) return;
    const zs = [...items.values()].map((item) => item.z || 0);
    let z = dir > 0 ? Math.max(...zs) : Math.min(...zs);
    const ops = selected.map((item) => {
      z += dir;
      return { coll: "items", id: item.id, before: clone(item), after: { ...item, z } };
    });
    await commit(ops);
  }

  async function placeImage(file) {
    try {
      const placed = await compressImage(doc, file);
      if (placed.src.length > 900000) {
        onError(new Error("That image is too large. Choose a smaller file."));
        return;
      }
      const at = imageAt || screenToWorld(viewport.getBoundingClientRect().width / 2, viewport.getBoundingClientRect().height / 2, state.camera);
      const scale = Math.min(1, 420 / Math.max(placed.w, placed.h));
      const item = {
        id: newId(),
        type: "image",
        x: round(at.x),
        y: round(at.y),
        w: Math.max(40, Math.round(placed.w * scale)),
        h: Math.max(40, Math.round(placed.h * scale)),
        src: placed.src,
        z: Date.now(),
      };
      await commit([{ coll: "items", id: item.id, before: null, after: item }]);
      state.selected = new Set([item.id]);
    } catch (err) {
      onError(err);
    }
  }

  function beginEdit(id) {
    const item = items.get(id);
    if (!item || !["text", "sticky", "node", "frame"].includes(item.type)) return;
    state.editing = id;
    state.editBefore = clone(item);
    render();
    const node = world.querySelector(`[data-id="${cssEscape(id)}"] .obj-text`);
    if (!node) return;
    node.focus();
    try {
      const range = doc.createRange();
      range.selectNodeContents(node);
      range.collapse(false);
      const sel = doc.getSelection?.();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } catch { /* empty text */ }
  }

  async function finishEdit(id) {
    if (state.editing !== id) return;
    const node = world.querySelector(`[data-id="${cssEscape(id)}"] .obj-text`);
    const text = node ? readText(node) : (items.get(id)?.text ?? "");
    const before = state.editBefore;
    state.editing = null;
    state.editBefore = null;
    clearTimeout(saveTimer);
    if (before && before.text !== text) {
      const current = items.get(id) || before;
      try { await commit([{ coll: "items", id, before, after: { ...current, text } }]); } catch { /* reported */ }
    }
    if (state.dirty) {
      state.dirty = false;
      pull();
    }
    render();
  }

  function scheduleText(id, text) {
    const current = items.get(id);
    if (!current) return;
    items.set(id, { ...current, text });
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const latest = items.get(id);
      if (latest) void store.apply([{ coll: "items", id, data: latest }]).catch(onError);
    }, 350);
  }

  function beginEdgeEdit(id) {
    const edge = edges.get(id);
    if (!edge) return;
    state.editingEdge = id;
    state.editBefore = clone(edge);
    state.selectedEdges = new Set([id]);
    render();
    const input = world.querySelector(`[data-edge-edit="${cssEscape(id)}"]`);
    input?.focus();
  }

  async function finishEdgeEdit(id) {
    if (state.editingEdge !== id) return;
    const input = world.querySelector(`[data-edge-edit="${cssEscape(id)}"]`);
    const label = input ? input.value : (edges.get(id)?.label || "");
    const before = state.editBefore;
    state.editingEdge = null;
    state.editBefore = null;
    if (before && before.label !== label) {
      try { await commit([{ coll: "edges", id, before, after: { ...before, label } }]); } catch { /* reported */ }
    }
    if (state.dirty) {
      state.dirty = false;
      pull();
    }
    render();
  }

  async function deleteSelection() {
    if (!state.selected.size && !state.selectedEdges.size) return;
    const ops = [];
    const doomed = new Set(state.selected);
    for (const edge of edges.values()) {
      if (doomed.has(edge.from) || doomed.has(edge.to) || state.selectedEdges.has(edge.id)) {
        ops.push({ coll: "edges", id: edge.id, before: clone(edge), after: null });
      }
    }
    for (const id of doomed) {
      const item = items.get(id);
      if (item) ops.push({ coll: "items", id, before: clone(item), after: null });
    }
    state.selected.clear();
    state.selectedEdges.clear();
    await commit(ops);
  }

  async function duplicateSelection() {
    if (!state.selected.size) return;
    const ops = [];
    const next = new Set();
    for (const id of state.selected) {
      const item = items.get(id);
      if (!item) continue;
      const copy = translateItem(clone(item), 24, 24);
      copy.id = newId();
      copy.z = Date.now();
      ops.push({ coll: "items", id: copy.id, before: null, after: copy });
      next.add(copy.id);
    }
    state.selected = next;
    await commit(ops);
  }

  function onDoubleClick(ev) {
    if (state.tool !== "select") return;
    const worldPt = eventWorld(ev);
    const edge = hitEdgeAt(worldPt.x, worldPt.y);
    if (edge) {
      beginEdgeEdit(edge.id);
      return;
    }
    const hit = hitAt(worldPt.x, worldPt.y);
    if (hit && ["text", "sticky", "node", "frame"].includes(hit.type)) beginEdit(hit.id);
  }

  function startPinch() {
    const pts = [...state.pointers.values()];
    if (pts.length < 2) return;
    state.drag = null;
    const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
    const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    const rect = viewport.getBoundingClientRect();
    state.pinch = { dist, z: state.camera.z, local: { x: mid.x - rect.left, y: mid.y - rect.top } };
  }

  function movePinch() {
    const pts = [...state.pointers.values()];
    if (pts.length < 2 || !state.pinch) return;
    const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
    const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    const rect = viewport.getBoundingClientRect();
    const local = { x: mid.x - rect.left, y: mid.y - rect.top };
    const worldPt = screenToWorld(state.pinch.local.x, state.pinch.local.y, { ...state.camera, z: state.pinch.z });
    const z = Math.max(0.2, Math.min(4, state.pinch.z * (dist / state.pinch.dist)));
    state.camera = {
      z,
      x: local.x - worldPt.x * z + (local.x - state.pinch.local.x),
      y: local.y - worldPt.y * z + (local.y - state.pinch.local.y),
    };
    applyCamera();
  }

  function pushLaser(worldPt) {
    state.laserTrail.push({ x: worldPt.x, y: worldPt.y, t: Date.now() });
    state.laserTrail = state.laserTrail.slice(-16);
    renderCursors();
    if (!state.laserFrame) state.laserFrame = doc.defaultView.requestAnimationFrame(fadeLaser);
  }

  function fadeLaser() {
    const now = Date.now();
    state.laserTrail = state.laserTrail.filter((point) => now - point.t < 650);
    renderCursors();
    state.laserFrame = state.laserTrail.length ? doc.defaultView.requestAnimationFrame(fadeLaser) : 0;
  }

  function reportCursor(worldPt) {
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => {
      onCursor({
        x: worldPt.x,
        y: worldPt.y,
        laser: state.tool === "laser",
        color: state.tool === "laser" ? "#e11d2e" : (activePen()?.color || "#1f4e79"),
        points: state.tool === "laser" ? state.laserTrail.slice(-12).map((point) => ({ x: point.x, y: point.y })) : [],
      });
    }, 40);
  }

  function render() {
    world.replaceChildren();
    const edgeSvg = doc.createElementNS(SVG_NS, "svg");
    edgeSvg.setAttribute("class", "edges");
    for (const edge of edges.values()) {
      const from = items.get(edge.from);
      const to = items.get(edge.to);
      if (!from || !to) continue;
      if (hiddenByCollapse(items, edges.values(), from.id) || hiddenByCollapse(items, edges.values(), to.id)) continue;
      const path = doc.createElementNS(SVG_NS, "path");
      if ((edge.kind || "mind") === "connector") {
        const geometry = connectorGeometry(viewOf(from), viewOf(to), edge.route || "straight");
        path.setAttribute("d", geometry.d);
        if (edge.arrow !== false) path.setAttribute("marker-end", "url(#arrow)");
      } else {
        path.setAttribute("d", edgePath(viewOf(from), viewOf(to)));
      }
      path.setAttribute("class", "link");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", edge.color || "#8d877c");
      path.setAttribute("stroke-width", state.selectedEdges.has(edge.id) ? "3.5" : "2");
      edgeSvg.append(path);
      const labelPoint = (edge.kind || "mind") === "connector"
        ? connectorGeometry(viewOf(from), viewOf(to), edge.route || "straight").labelAt
        : {
          x: (itemBounds(viewOf(from)).x + itemBounds(viewOf(from)).w + itemBounds(viewOf(to)).x) / 2,
          y: (itemBounds(viewOf(from)).y + itemBounds(viewOf(to)).y) / 2,
        };
      if (state.editingEdge === edge.id || edge.label) {
        if (state.editingEdge === edge.id) {
          const input = doc.createElement("input");
          input.className = "edge-edit";
          input.value = edge.label || "";
          input.dataset.edgeEdit = edge.id;
          input.style.left = `${labelPoint.x}px`;
          input.style.top = `${labelPoint.y}px`;
          input.addEventListener("blur", () => void finishEdgeEdit(edge.id));
          input.addEventListener("keydown", (ev) => ev.stopPropagation());
          world.append(input);
        } else {
          const label = el(doc, "div", "edge-label", edge.label);
          label.dataset.edge = edge.id;
          label.style.left = `${labelPoint.x}px`;
          label.style.top = `${labelPoint.y}px`;
          world.append(label);
        }
      }
    }
    const marker = doc.createElementNS(SVG_NS, "defs");
    marker.innerHTML = `<marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="#5c564e"></path></marker>`;
    edgeSvg.prepend(marker);
    world.append(edgeSvg);

    const cuts = new Map();
    if (state.eraserPoints.length) {
      const radius = state.eraserSize / state.camera.z;
      for (const item of items.values()) {
        if (item.type !== "stroke") continue;
        const runs = cutStroke(item.points, state.eraserPoints, radius);
        if (runs != null) cuts.set(item.id, runs);
      }
    }
    const ordered = visibleItems().filter((item) => item.type !== "stroke" || !cuts.has(item.id)).sort((a, b) => (a.z || 0) - (b.z || 0));
    for (const [id, runs] of cuts) {
      const source = items.get(id);
      runs.forEach((run, index) => ordered.push({ ...source, id: `${id}-cut-${index}`, points: run, z: source.z || 0 }));
    }
    if (state.live?.points) {
      ordered.push({
        id: "live-stroke",
        type: "stroke",
        pen: state.live.pen,
        points: state.live.points,
        color: state.live.color,
        size: state.live.size,
        opacity: state.live.opacity,
        z: Number.MAX_SAFE_INTEGER,
      });
    }
    if (state.live && state.live.type) ordered.push(state.live);
    const ink = ordered.filter((item) => item.type === "stroke" && item.pen === "highlighter");
    const body = ordered.filter((item) => !(item.type === "stroke" && item.pen === "highlighter"));
    for (const item of body) world.append(renderItem(item));
    for (const item of ink) world.append(renderItem(item));
    if (state.drag?.mode === "connector" && state.live && state.drag.fromId) {
      const from = items.get(state.drag.fromId);
      if (from) {
        const bounds = itemBounds(from);
        const path = doc.createElementNS(SVG_NS, "path");
        path.setAttribute("d", `M ${bounds.x + bounds.w / 2} ${bounds.y + bounds.h / 2} L ${state.live.x} ${state.live.y}`);
        path.setAttribute("stroke", "#5c564e");
        path.setAttribute("stroke-width", "2");
        path.setAttribute("fill", "none");
        path.setAttribute("stroke-dasharray", "5 4");
        edgeSvg.append(path);
      }
    }
    for (const guide of state.guides) {
      const line = doc.createElementNS(SVG_NS, "path");
      line.setAttribute("d", guide.vertical ? `M ${guide.x} -4000 L ${guide.x} 4000` : `M -4000 ${guide.y} L 4000 ${guide.y}`);
      line.setAttribute("class", "guide");
      edgeSvg.append(line);
    }
    renderSelection();
    if (!items.size && !edges.size && !state.live) {
      const empty = el(doc, "div", "empty-board", "This board is empty. Try a pen, highlighter, sticky, connector, or mind map.");
      empty.style.left = "80px";
      empty.style.top = "72px";
      world.append(empty);
    }
    refreshChrome();
  }

  function renderItem(item) {
    const bounds = itemBounds(item);
    const node = el(doc, "div", `obj obj-${item.type}`);
    node.dataset.id = item.id;
    if (item.pen) node.dataset.pen = item.pen;
    if (item.id === state.dropTarget) node.dataset.drop = "1";
    node.style.left = `${bounds.x}px`;
    node.style.top = `${bounds.y}px`;
    node.style.width = `${Math.max(bounds.w, 1)}px`;
    node.style.height = `${Math.max(bounds.h, 1)}px`;
    if (item.id === state.editing) node.dataset.editing = "1";
    if (item.type === "stroke" || item.type === "shape") node.append(renderVector(item, bounds));
    else if (item.type === "image") {
      const img = el(doc, "img", "obj-img");
      img.src = item.src || "";
      img.alt = "";
      img.draggable = false;
      node.append(img);
    } else {
      if (item.type === "frame") node.dataset.frame = "1";
      const text = el(doc, "div", "obj-text");
      text.textContent = item.text || (item.type === "frame" ? "Frame" : "");
      text.style.color = item.color || "#1d1c1a";
      text.style.fontSize = `${item.size || (item.type === "frame" ? 14 : 18)}px`;
      if (item.type === "sticky" || item.type === "node") node.style.background = stickyFill(item.fill);
      if (item.id === state.editing) {
        text.contentEditable = "true";
        text.spellcheck = false;
        text.addEventListener("input", () => scheduleText(item.id, readText(text)));
        text.addEventListener("blur", () => void finishEdit(item.id));
        text.addEventListener("keydown", (ev) => ev.stopPropagation());
      }
      node.append(text);
      if (item.type === "node" && [...edges.values()].some((edge) => (edge.kind || "mind") === "mind" && edge.from === item.id)) {
        const chevron = el(doc, "button", "collapse", item.collapsed ? "Expand" : "Fold");
        chevron.type = "button";
        chevron.dataset.collapse = item.id;
        node.append(chevron);
      }
    }
    return node;
  }

  function renderVector(item, bounds) {
    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", String(Math.max(bounds.w, 1)));
    svg.setAttribute("height", String(Math.max(bounds.h, 1)));
    svg.setAttribute("class", "vector");
    if (item.type === "stroke") {
      const local = (item.points || []).map((point) => [point[0] - bounds.x, point[1] - bounds.y]);
      const look = penLook(item.pen || "ballpoint");
      const add = (width, alpha) => {
        const path = doc.createElementNS(SVG_NS, "path");
        path.setAttribute("d", strokePathD(local));
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", item.color || "#1d1c1a");
        path.setAttribute("stroke-width", String(width));
        path.setAttribute("stroke-linecap", look.cap);
        path.setAttribute("stroke-linejoin", look.join);
        path.setAttribute("stroke-opacity", String(alpha));
        svg.append(path);
      };
      if (look.soft) add((item.size || 4) * 1.85, (item.opacity ?? 1) * 0.28);
      add(item.size || 2.4, item.pen === "highlighter" ? (item.opacity ?? 0.45) : (item.opacity ?? 1));
      return svg;
    }
    const color = item.color || "#1d1c1a";
    const size = item.size || 2;
    if (item.kind === "rect" || item.kind === "ellipse") {
      const shape = doc.createElementNS(SVG_NS, item.kind === "ellipse" ? "ellipse" : "rect");
      const inset = size / 2;
      if (item.kind === "ellipse") {
        shape.setAttribute("cx", String(bounds.w / 2));
        shape.setAttribute("cy", String(bounds.h / 2));
        shape.setAttribute("rx", String(Math.max(1, bounds.w / 2 - inset)));
        shape.setAttribute("ry", String(Math.max(1, bounds.h / 2 - inset)));
      } else {
        shape.setAttribute("x", String(inset));
        shape.setAttribute("y", String(inset));
        shape.setAttribute("width", String(Math.max(1, bounds.w - size)));
        shape.setAttribute("height", String(Math.max(1, bounds.h - size)));
        shape.setAttribute("rx", "4");
      }
      shape.setAttribute("fill", !item.fill || item.fill === "none" ? "none" : item.fill);
      shape.setAttribute("stroke", color);
      shape.setAttribute("stroke-width", String(size));
      svg.append(shape);
      return svg;
    }
    const x1 = item.x - bounds.x;
    const y1 = item.y - bounds.y;
    const x2 = item.x + item.w - bounds.x;
    const y2 = item.y + item.h - bounds.y;
    const line = doc.createElementNS(SVG_NS, "line");
    line.setAttribute("x1", String(x1));
    line.setAttribute("y1", String(y1));
    line.setAttribute("x2", String(x2));
    line.setAttribute("y2", String(y2));
    line.setAttribute("stroke", color);
    line.setAttribute("stroke-width", String(size));
    line.setAttribute("stroke-linecap", "round");
    svg.append(line);
    if (item.kind === "arrow") {
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const head = 10 + size;
      const poly = doc.createElementNS(SVG_NS, "polygon");
      poly.setAttribute("points", `${x2},${y2} ${x2 - Math.cos(ang - 0.4) * head},${y2 - Math.sin(ang - 0.4) * head} ${x2 - Math.cos(ang + 0.4) * head},${y2 - Math.sin(ang + 0.4) * head}`);
      poly.setAttribute("fill", color);
      svg.append(poly);
    }
    return svg;
  }

  function renderSelection() {
    const selected = [...state.selected].map((id) => items.get(id)).filter(Boolean).map(viewOf).filter((item) => !item.hidden);
    if (!selected.length || state.tool !== "select") return;
    const bounds = unionBounds(selected);
    if (!bounds) return;
    const box = el(doc, "div", "selection");
    box.style.left = `${bounds.x}px`;
    box.style.top = `${bounds.y}px`;
    box.style.width = `${bounds.w}px`;
    box.style.height = `${bounds.h}px`;
    if (selected.length === 1) {
      const item = selected[0];
      const handles = item.type === "shape" && (item.kind === "line" || item.kind === "arrow")
        ? ["start", "end"]
        : ["nw", "ne", "se", "sw"];
      for (const handle of handles) {
        const btn = el(doc, "button", `handle handle-${handle}`);
        btn.type = "button";
        btn.dataset.handle = handle;
        btn.title = "Resize";
        if (handle === "start" || handle === "end") {
          const px = handle === "start" ? item.x : item.x + item.w;
          const py = handle === "start" ? item.y : item.y + item.h;
          btn.style.left = `${px - bounds.x}px`;
          btn.style.top = `${py - bounds.y}px`;
        }
        box.append(btn);
      }
    }
    world.append(box);
  }

  function renderCursors() {
    cursorLayer.replaceChildren();
    const drawDot = (x, y, color, name, alpha = 1) => {
      const screen = { x: x * state.camera.z + state.camera.x, y: y * state.camera.z + state.camera.y };
      const dot = el(doc, "div", "cursor-dot");
      dot.style.left = `${screen.x}px`;
      dot.style.top = `${screen.y}px`;
      dot.style.background = color;
      dot.style.opacity = String(alpha);
      if (name) {
        const label = el(doc, "span", "cursor-name", name);
        dot.append(label);
      }
      cursorLayer.append(dot);
    };
    const now = Date.now();
    for (const point of state.laserTrail) drawDot(point.x, point.y, "#e11d2e", "", Math.max(0.15, 1 - (now - point.t) / 650));
    for (const cursor of state.cursors) {
      if (cursor.laser && cursor.points) {
        cursor.points.forEach((point, index) => drawDot(point.x, point.y, cursor.color || "#e11d2e", "", 0.35 + index / cursor.points.length));
      }
      drawDot(cursor.x, cursor.y, cursor.color || "#1f4e79", cursor.name || "");
    }
  }

  function openHelp() {
    if (help.showModal) help.showModal();
  }

  async function exportPNG() {
    const canvas = await renderBoardCanvas(doc, items, edges);
    const blob = await canvasToPngBlob(canvas);
    if (!blob) throw new Error("Could not save a PNG.");
    downloadBytes(doc, new Uint8Array(await blob.arrayBuffer()), "board.png", "image/png");
  }

  async function exportPDF() {
    const canvas = await renderBoardCanvas(doc, items, edges);
    const jpeg = canvasToJpegBytes(canvas);
    const pdf = buildPdf(jpeg, canvas.width, canvas.height);
    downloadBytes(doc, pdf, "board.pdf", "application/pdf");
  }

  return {
    destroy() {
      clearTimeout(saveTimer);
      clearTimeout(cursorTimer);
      if (state.laserFrame) doc.defaultView.cancelAnimationFrame(state.laserFrame);
      abort.abort();
      unsub();
      root.remove();
    },
    setTool,
    setStroke,
    setFill,
    undo,
    redo,
    clearAll,
    deleteSelection,
    exportPNG,
    exportPDF,
    setCursors(list) {
      state.cursors = list || [];
      renderCursors();
    },
    whenIdle() { return idle; },
    get camera() { return { ...state.camera }; },
  };
}

export function compressImage(doc, file, maxEdge = 1400, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new doc.defaultView.Image();
    img.onload = () => {
      const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = doc.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve({ src: canvas.toDataURL("image/jpeg", quality), w, h });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read that image."));
    };
    img.src = url;
  });
}
