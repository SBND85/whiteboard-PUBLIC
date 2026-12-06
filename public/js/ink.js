import { distToSeg } from "./geometry.js";

export const PEN_DEFAULTS = {
  ballpoint: { color: "#1d1c1a", size: 2.4, opacity: 1 },
  felt: { color: "#1f4b99", size: 8, opacity: 0.9 },
  highlighter: { color: "#ffe14a", size: 28, opacity: 0.45 },
  marker: { color: "#c23b2e", size: 18, opacity: 0.96 },
};

export function penLook(pen) {
  if (pen === "highlighter") return { cap: "butt", join: "bevel", soft: false, blend: "multiply" };
  if (pen === "marker") return { cap: "square", join: "miter", soft: false, blend: "normal" };
  if (pen === "felt") return { cap: "round", join: "round", soft: true, blend: "normal" };
  return { cap: "round", join: "round", soft: false, blend: "normal" };
}

export function smoothPoints(points) {
  if (!points || points.length < 3) return (points || []).map((point) => [point[0], point[1]]);
  const out = [[points[0][0], points[0][1]]];
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const cur = points[i];
    const next = points[i + 1];
    out.push([
      cur[0] * 0.5 + (prev[0] + next[0]) * 0.25,
      cur[1] * 0.5 + (prev[1] + next[1]) * 0.25,
    ]);
  }
  const last = points[points.length - 1];
  out.push([last[0], last[1]]);
  return out;
}

export function strokePathD(points) {
  if (!points.length) return "";
  if (points.length === 1) return `M ${points[0][0]} ${points[0][1]} l 0.2 0`;
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const midX = (points[i][0] + points[i + 1][0]) / 2;
    const midY = (points[i][1] + points[i + 1][1]) / 2;
    d += ` Q ${points[i][0]} ${points[i][1]} ${midX} ${midY}`;
  }
  const end = points[points.length - 1];
  d += ` L ${end[0]} ${end[1]}`;
  return d;
}

function pointHit(points, index, eraserPoints, radius) {
  const point = points[index];
  for (const eraser of eraserPoints) {
    if (Math.hypot(point[0] - eraser[0], point[1] - eraser[1]) <= radius) return true;
  }
  if (index > 0) {
    const prev = points[index - 1];
    for (const eraser of eraserPoints) {
      if (distToSeg(eraser[0], eraser[1], prev[0], prev[1], point[0], point[1]) <= radius) return true;
    }
  }
  return false;
}

export function cutStroke(points, eraserPoints, radius) {
  if (!points?.length || !eraserPoints?.length) return null;
  const killed = points.map((_, index) => pointHit(points, index, eraserPoints, radius));
  if (!killed.some(Boolean)) return null;
  const runs = [];
  let current = [];
  for (let i = 0; i < points.length; i += 1) {
    if (!killed[i]) current.push([points[i][0], points[i][1]]);
    else if (current.length) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length) runs.push(current);
  return runs.filter((run) => run.length >= 2);
}
