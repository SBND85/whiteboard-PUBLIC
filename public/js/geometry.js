export function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

export function screenToWorld(sx, sy, cam) {
  return { x: (sx - cam.x) / cam.z, y: (sy - cam.y) / cam.z };
}

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function distToSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const x = x1 + t * dx;
  const y = y1 + t * dy;
  return Math.hypot(px - x, py - y);
}

export function itemBounds(item) {
  if (!item) return { x: 0, y: 0, w: 1, h: 1 };
  if (item.type === "stroke") {
    const pts = item.points || [];
    if (!pts.length) return { x: item.x || 0, y: item.y || 0, w: 1, h: 1 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of pts) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    return {
      x: minX,
      y: minY,
      w: Math.max(1, maxX - minX),
      h: Math.max(1, maxY - minY),
    };
  }
  if (item.type === "shape" && (item.kind === "line" || item.kind === "arrow")) {
    const x2 = item.x + item.w;
    const y2 = item.y + item.h;
    return {
      x: Math.min(item.x, x2),
      y: Math.min(item.y, y2),
      w: Math.max(1, Math.abs(item.w)),
      h: Math.max(1, Math.abs(item.h)),
    };
  }
  const w = item.w || 1;
  const h = item.h || 1;
  return {
    x: (item.x || 0) + (w < 0 ? w : 0),
    y: (item.y || 0) + (h < 0 ? h : 0),
    w: Math.max(1, Math.abs(w)),
    h: Math.max(1, Math.abs(h)),
  };
}

export function unionBounds(list) {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const item of list) {
    const b = itemBounds(item);
    x1 = Math.min(x1, b.x);
    y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w);
    y2 = Math.max(y2, b.y + b.h);
  }
  if (!Number.isFinite(x1)) return null;
  return { x: x1, y: y1, w: Math.max(1, x2 - x1), h: Math.max(1, y2 - y1) };
}

export function boundsIntersect(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function hitItem(item, x, y, pad = 6) {
  if (!item) return false;
  if (item.type === "stroke") {
    const pts = item.points || [];
    const reach = (item.size || 2) / 2 + pad;
    if (pts.length === 1) return Math.hypot(x - pts[0][0], y - pts[0][1]) <= reach;
    for (let i = 1; i < pts.length; i += 1) {
      const a = pts[i - 1];
      const b = pts[i];
      if (distToSeg(x, y, a[0], a[1], b[0], b[1]) <= reach) return true;
    }
    return false;
  }
  if (item.type === "shape" && (item.kind === "line" || item.kind === "arrow")) {
    const reach = (item.size || 2) + pad;
    return distToSeg(x, y, item.x, item.y, item.x + item.w, item.y + item.h) <= reach;
  }
  if (item.type === "shape" && item.kind === "ellipse") {
    const rx = item.w / 2;
    const ry = item.h / 2;
    if (rx <= 0 || ry <= 0) return false;
    const nx = (x - (item.x + rx)) / rx;
    const ny = (y - (item.y + ry)) / ry;
    return nx * nx + ny * ny <= 1.08;
  }
  const b = itemBounds(item);
  return x >= b.x - pad && y >= b.y - pad && x <= b.x + b.w + pad && y <= b.y + b.h + pad;
}

export function translateItem(item, dx, dy) {
  if (!dx && !dy) return item;
  if (item.type === "stroke") {
    return {
      ...item,
      points: (item.points || []).map(([x, y]) => [x + dx, y + dy]),
    };
  }
  return { ...item, x: item.x + dx, y: item.y + dy };
}

export function resizeBox(start, handle, px, py, min) {
  let x1 = start.x;
  let y1 = start.y;
  let x2 = start.x + start.w;
  let y2 = start.y + start.h;
  if (handle.includes("w")) x1 = px;
  if (handle.includes("e")) x2 = px;
  if (handle.includes("n")) y1 = py;
  if (handle.includes("s")) y2 = py;
  let x = Math.min(x1, x2);
  let y = Math.min(y1, y2);
  let w = Math.abs(x2 - x1);
  let h = Math.abs(y2 - y1);
  if (w < min) {
    if (handle.includes("w")) x = Math.max(x1, x2) - min;
    w = min;
  }
  if (h < min) {
    if (handle.includes("n")) y = Math.max(y1, y2) - min;
    h = min;
  }
  return { x, y, w, h };
}

export function resizeItem(item, handle, px, py) {
  if (item.type === "shape" && (item.kind === "line" || item.kind === "arrow")) {
    if (handle === "start" || handle === "nw") {
      const x2 = item.x + item.w;
      const y2 = item.y + item.h;
      return { ...item, x: px, y: py, w: x2 - px, h: y2 - py };
    }
    return { ...item, w: px - item.x, h: py - item.y };
  }
  if (item.type === "stroke") {
    const start = itemBounds(item);
    const box = resizeBox(start, handle, px, py, 8);
    const sx = start.w === 0 ? 1 : box.w / start.w;
    const sy = start.h === 0 ? 1 : box.h / start.h;
    return {
      ...item,
      points: (item.points || []).map(([x, y]) => [
        box.x + (x - start.x) * sx,
        box.y + (y - start.y) * sy,
      ]),
    };
  }
  const min = item.type === "shape" ? 8 : 36;
  const box = resizeBox(item, handle, px, py, min);
  return { ...item, ...box };
}

export function edgePath(from, to) {
  const a = itemBounds(from);
  const b = itemBounds(to);
  const acx = a.x + a.w / 2;
  const acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2;
  const bcy = b.y + b.h / 2;
  const dx = bcx - acx;
  const dy = bcy - acy;
  let x1;
  let y1;
  let x2;
  let y2;
  if (Math.abs(dx) >= Math.abs(dy)) {
    const dir = dx >= 0 ? 1 : -1;
    x1 = dir > 0 ? a.x + a.w : a.x;
    y1 = acy;
    x2 = dir > 0 ? b.x : b.x + b.w;
    y2 = bcy;
    const c = Math.max(36, Math.abs(x2 - x1) / 2);
    return `M ${x1} ${y1} C ${x1 + dir * c} ${y1}, ${x2 - dir * c} ${y2}, ${x2} ${y2}`;
  }
  const dir = dy >= 0 ? 1 : -1;
  x1 = acx;
  y1 = dir > 0 ? a.y + a.h : a.y;
  x2 = bcx;
  y2 = dir > 0 ? b.y : b.y + b.h;
  const c = Math.max(36, Math.abs(y2 - y1) / 2);
  return `M ${x1} ${y1} C ${x1} ${y1 + dir * c}, ${x2} ${y2 - dir * c}, ${x2} ${y2}`;
}
