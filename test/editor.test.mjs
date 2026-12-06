import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createBoardController } from "../public/js/editor.js";
import { createMemoryStore } from "./memory-store.mjs";

function mount() {
  const dom = new JSDOM("<!DOCTYPE html><body></body>", { pretendToBeVisual: true });
  const { document } = dom.window;
  if (typeof dom.window.PointerEvent !== "function") {
    dom.window.PointerEvent = class PointerEvent extends dom.window.MouseEvent {
      constructor(type, init = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.pointerType = init.pointerType || "mouse";
      }
    };
  }
  const parent = document.createElement("div");
  document.body.append(parent);
  const store = createMemoryStore();
  const ui = createBoardController({
    document,
    parent,
    store,
    confirm: async () => true,
  });
  const viewport = parent.querySelector(".viewport");
  viewport.getBoundingClientRect = () => ({
    left: 0, top: 0, width: 900, height: 600, right: 900, bottom: 600, x: 0, y: 0, toJSON() { return {}; },
  });
  function pointer(type, worldX, worldY) {
    const cam = ui.camera;
    viewport.dispatchEvent(new dom.window.PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: worldX * cam.z + cam.x,
      clientY: worldY * cam.z + cam.y,
      pointerId: 1,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
    }));
  }
  return { ui, store, parent, pointer };
}

test("the tools are on one screen", () => {
  const { ui, parent } = mount();
  const labels = [...parent.querySelectorAll("button")].map((btn) => btn.textContent);
  for (const label of ["Select", "Hand", "Pen", "Felt", "Highlighter", "Marker", "Eraser", "Laser", "Text", "Sticky", "Image", "Rectangle", "Ellipse", "Line", "Arrow", "Connect", "Straight", "Elbow", "Frame", "Mind map", "Child", "Sibling", "Parent", "Fold", "Tidy", "Front", "Back", "Undo", "Redo", "PNG", "PDF"]) {
    assert.ok(labels.includes(label), label);
  }
  ui.destroy();
});

test("pen strokes undo and redo", async () => {
  const { ui, store, pointer } = mount();
  ui.setTool("ballpoint");
  pointer("pointerdown", 20, 20);
  pointer("pointermove", 80, 40);
  pointer("pointerup", 120, 90);
  await ui.whenIdle();
  assert.equal(store.getItems().size, 1);
  assert.equal([...store.getItems().values()][0].type, "stroke");
  await ui.undo();
  await ui.whenIdle();
  assert.equal(store.getItems().size, 0);
  await ui.redo();
  await ui.whenIdle();
  assert.equal(store.getItems().size, 1);
  ui.destroy();
});

test("the eraser cuts strokes and leaves stickies", async () => {
  const { ui, store, pointer } = mount();
  ui.setTool("ballpoint");
  pointer("pointerdown", 10, 10);
  pointer("pointermove", 40, 10);
  pointer("pointerup", 70, 10);
  await ui.whenIdle();
  ui.setTool("sticky");
  pointer("pointerdown", 200, 200);
  pointer("pointerup", 200, 200);
  await ui.whenIdle();
  assert.equal(store.getItems().size, 2);
  ui.setTool("eraser");
  pointer("pointerdown", 40, 10);
  pointer("pointerup", 40, 10);
  await ui.whenIdle();
  const left = [...store.getItems().values()];
  assert.ok(left.some((item) => item.type === "sticky"));
  assert.equal(left.filter((item) => item.type === "stroke").length, 0);
  ui.destroy();
});

test("highlighter strokes are wide and translucent", async () => {
  const { ui, store, parent, pointer } = mount();
  ui.setTool("highlighter");
  pointer("pointerdown", 12, 30);
  pointer("pointermove", 80, 34);
  pointer("pointerup", 140, 36);
  await ui.whenIdle();
  const stroke = [...store.getItems().values()][0];
  assert.equal(stroke.pen, "highlighter");
  assert.ok(stroke.size >= 20);
  assert.ok(stroke.opacity < 0.7);
  const drawn = parent.querySelector('[data-pen="highlighter"] path');
  assert.equal(drawn.getAttribute("stroke-linecap"), "butt");
  ui.destroy();
});

test("a sticky keeps its color and comes forward when dragged", async () => {
  const { ui, store, pointer } = mount();
  ui.setTool("sticky");
  pointer("pointerdown", 40, 40);
  pointer("pointerup", 40, 40);
  await ui.whenIdle();
  const first = [...store.getItems().values()][0];
  await ui.setFill("#c45b86");
  await ui.whenIdle();
  ui.setTool("select");
  pointer("pointerdown", first.x + 20, first.y + 20);
  pointer("pointermove", first.x + 80, first.y + 30);
  pointer("pointerup", first.x + 90, first.y + 40);
  await ui.whenIdle();
  const moved = store.getItems().get(first.id);
  assert.equal(moved.fill, "#c45b86");
  assert.ok(moved.z >= first.z);
  assert.ok(moved.x > first.x);
  ui.destroy();
});

test("connectors stay attached to both objects", async () => {
  const { ui, store, parent, pointer } = mount();
  ui.setTool("rect");
  pointer("pointerdown", 20, 20);
  pointer("pointermove", 90, 80);
  pointer("pointerup", 100, 90);
  await ui.whenIdle();
  pointer("pointerdown", 220, 20);
  pointer("pointermove", 300, 80);
  pointer("pointerup", 320, 100);
  await ui.whenIdle();
  const shapes = [...store.getItems().values()];
  ui.setTool("connector");
  pointer("pointerdown", shapes[0].x + 10, shapes[0].y + 10);
  pointer("pointerup", shapes[1].x + 10, shapes[1].y + 10);
  await ui.whenIdle();
  const edge = [...store.getEdges().values()][0];
  assert.equal(edge.kind, "connector");
  assert.equal(edge.route, "straight");
  assert.equal(edge.arrow, true);
  const before = parent.querySelector(".edges path.link").getAttribute("d");
  ui.setTool("select");
  pointer("pointerdown", shapes[1].x + 8, shapes[1].y + 8);
  pointer("pointermove", shapes[1].x + 60, shapes[1].y + 8);
  pointer("pointerup", shapes[1].x + 70, shapes[1].y + 20);
  await ui.whenIdle();
  const after = parent.querySelector(".edges path.link").getAttribute("d");
  assert.notEqual(before, after);
  assert.equal(store.getEdges().get(edge.id).from, shapes[0].id);
  assert.equal(store.getEdges().get(edge.id).to, shapes[1].id);
  ui.destroy();
});

test("mind map creates a node, a child, and an edge", async () => {
  const { ui, store, parent, pointer } = mount();
  ui.setTool("mind");
  pointer("pointerdown", 30, 40);
  pointer("pointerup", 30, 40);
  await ui.whenIdle();
  const root = [...store.getItems().values()][0];
  assert.equal(root.type, "node");
  pointer("pointerdown", root.x + 20, root.y + 20);
  pointer("pointerup", root.x + 20, root.y + 20);
  await ui.whenIdle();
  assert.equal(store.getItems().size, 2);
  assert.equal(store.getEdges().size, 1);
  const edge = [...store.getEdges().values()][0];
  assert.equal(edge.from, root.id);
  ui.setTool("select");
  const child = [...store.getItems().values()].find((item) => item.id !== root.id);
  pointer("pointerdown", child.x + 10, child.y + 10);
  pointer("pointermove", child.x + 50, child.y + 10);
  pointer("pointerup", child.x + 50, child.y + 24);
  await ui.whenIdle();
  const moved = store.getItems().get(child.id);
  assert.ok(moved.x > child.x);
  const third = { x: 640, y: 280 };
  ui.setTool("mind");
  pointer("pointerdown", third.x, third.y);
  pointer("pointerup", third.x, third.y);
  await ui.whenIdle();
  const extra = [...store.getItems().values()].find((item) => item.x === third.x);
  ui.setTool("select");
  pointer("pointerdown", extra.x + 12, extra.y + 12);
  pointer("pointermove", root.x + 30, root.y + 20);
  pointer("pointerup", root.x + 36, root.y + 24);
  await ui.whenIdle();
  assert.ok([...store.getEdges().values()].some((edge) => edge.from === root.id && edge.to === extra.id));
  ui.setTool("select");
  pointer("pointerdown", root.x + 12, root.y + 12);
  pointer("pointerup", root.x + 12, root.y + 12);
  await ui.whenIdle();
  const fold = [...parent.querySelectorAll("button")].find((btn) => btn.textContent === "Fold" && btn.className.includes("bar-btn"));
  fold.click();
  await ui.whenIdle();
  assert.equal(store.getItems().get(root.id).collapsed, true);
  assert.equal(parent.querySelector(`[data-id="${child.id}"]`), null);
  const tidy = [...parent.querySelectorAll("button")].find((btn) => btn.textContent === "Tidy");
  tidy.click();
  await ui.whenIdle();
  const laidChild = [...store.getItems().values()].find((item) => item.id !== root.id && item.type === "node" && !hidden(item, store));
  assert.ok(!laidChild || laidChild.x > store.getItems().get(root.id).x);
  ui.destroy();
});

function hidden() {
  return false;
}

test("dragging draws a rectangle", async () => {
  const { ui, store, pointer } = mount();
  ui.setTool("rect");
  pointer("pointerdown", 15, 15);
  pointer("pointermove", 90, 70);
  pointer("pointerup", 110, 80);
  await ui.whenIdle();
  const shape = [...store.getItems().values()][0];
  assert.equal(shape.kind, "rect");
  assert.ok(shape.w > 40);
  assert.ok(shape.h > 40);
  ui.destroy();
});
