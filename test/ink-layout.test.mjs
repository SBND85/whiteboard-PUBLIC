import assert from "node:assert/strict";
import test from "node:test";
import { cutStroke, smoothPoints } from "../public/js/ink.js";
import { alignItems, connectorGeometry, layoutMindPositions } from "../public/js/layout.js";
import { buildPdf } from "../public/js/export.js";

test("the eraser splits a stroke into two runs", () => {
  const points = [];
  for (let x = 0; x <= 100; x += 5) points.push([x, 0]);
  const runs = cutStroke(points, [[50, 0]], 8);
  assert.equal(runs.length, 2);
  assert.ok(runs[0].at(-1)[0] < 50);
  assert.ok(runs[1][0][0] > 50);
  assert.equal(cutStroke(points, [[400, 0]], 8), null);
});

test("smoothing keeps the start and end", () => {
  const smoothed = smoothPoints([[0, 0], [10, 8], [20, 0]]);
  assert.deepEqual(smoothed[0], [0, 0]);
  assert.deepEqual(smoothed.at(-1), [20, 0]);
});

test("connectors meet the edges of both shapes", () => {
  const from = { type: "shape", x: 0, y: 0, w: 40, h: 20 };
  const to = { type: "sticky", x: 120, y: 0, w: 40, h: 20 };
  const straight = connectorGeometry(from, to, "straight");
  assert.equal(straight.points[0][0], 40);
  assert.equal(straight.points.at(-1)[0], 120);
  const elbow = connectorGeometry(from, to, "elbow");
  assert.ok(elbow.points.length >= 3);
});

test("tidy layout places children to the right", () => {
  const nodes = [
    { id: "a", type: "node", x: 10, y: 10, w: 80, h: 40 },
    { id: "b", type: "node", x: 10, y: 200, w: 80, h: 40 },
  ];
  const edges = [{ id: "e", from: "a", to: "b", kind: "mind" }];
  const laid = layoutMindPositions(nodes, edges);
  assert.ok(laid.get("b").x > laid.get("a").x);
  assert.equal(laid.get("a").x, 10);
});

test("left align shares one x", () => {
  const items = [
    { id: "a", type: "sticky", x: 10, y: 0, w: 20, h: 20 },
    { id: "b", type: "sticky", x: 40, y: 30, w: 20, h: 20 },
  ];
  const next = alignItems(items, "left");
  assert.equal(next[0].x, 10);
  assert.equal(next[1].x, 10);
});

test("the PDF wraps a JPEG on one page", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const pdf = buildPdf(jpeg, 20, 10);
  const text = new TextDecoder().decode(pdf);
  assert.ok(text.startsWith("%PDF-1.4"));
  assert.ok(text.includes("%%EOF"));
  assert.ok(pdf.includes(0xff));
  assert.ok(pdf.includes(0xd8));
});
