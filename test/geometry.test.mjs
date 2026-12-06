import assert from "node:assert/strict";
import test from "node:test";
import { hitItem, itemBounds, resizeItem, screenToWorld, translateItem } from "../public/js/geometry.js";

test("screen points convert to board points", () => {
  const world = screenToWorld(140, 90, { x: 40, y: 30, z: 2 });
  assert.equal(world.x, 50);
  assert.equal(world.y, 30);
});

test("hits land on strokes and shape interiors", () => {
  const stroke = { type: "stroke", points: [[0, 0], [20, 0]], size: 4 };
  assert.equal(hitItem(stroke, 10, 1, 4), true);
  assert.equal(hitItem(stroke, 10, 30, 4), false);
  const rect = { type: "shape", kind: "rect", x: 10, y: 10, w: -20, h: 30 };
  const bounds = itemBounds(rect);
  assert.equal(bounds.x, -10);
  assert.equal(bounds.w, 20);
  assert.equal(hitItem(rect, 0, 20, 0), true);
});

test("move and resize change coordinates", () => {
  const node = { type: "node", x: 10, y: 10, w: 100, h: 40, text: "A" };
  const moved = translateItem(node, 15, -5);
  assert.deepEqual({ x: moved.x, y: moved.y }, { x: 25, y: 5 });
  const resized = resizeItem(node, "se", 80, 70);
  assert.equal(resized.w, 70);
  assert.equal(resized.h, 60);
});
