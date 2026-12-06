import { distToSeg, itemBounds, translateItem } from "./geometry.js";

export function mindEdges(edges) {
  return [...edges].filter((edge) => (edge.kind || "mind") === "mind");
}

export function mindParentMap(edges) {
  const parent = new Map();
  for (const edge of mindEdges(edges)) {
    if (!parent.has(edge.to)) parent.set(edge.to, edge.from);
  }
  return parent;
}

export function mindEdgeInto(edges, id) {
  for (const edge of mindEdges(edges)) {
    if (edge.to === id) return edge;
  }
  return null;
}

export function isMindDescendant(edges, ancestorId, nodeId) {
  const parent = mindParentMap(edges);
  let current = nodeId;
  const seen = new Set();
  while (parent.has(current) && !seen.has(current)) {
    if (current === ancestorId) return true;
    seen.add(current);
    current = parent.get(current);
  }
  return false;
}

export function hiddenByCollapse(items, edges, id) {
  const parent = mindParentMap(edges);
  let current = parent.get(id);
  const seen = new Set();
  while (current && !seen.has(current)) {
    const node = items.get(current);
    if (node?.collapsed) return true;
    seen.add(current);
    current = parent.get(current);
  }
  return false;
}

export function layoutMindPositions(nodes, edges) {
  const nodeList = nodes.filter((node) => node.type === "node");
  const byId = new Map(nodeList.map((node) => [node.id, node]));
  const parent = mindParentMap(edges);
  const kids = new Map();
  for (const [child, from] of parent) {
    const list = kids.get(from) || [];
    list.push(child);
    kids.set(from, list);
  }
  for (const list of kids.values()) {
    list.sort((a, b) => (byId.get(a)?.y || 0) - (byId.get(b)?.y || 0));
  }
  const roots = nodeList.filter((node) => !parent.has(node.id)).sort((a, b) => a.y - b.y || a.x - b.x);
  const positions = new Map();

  function place(id, depth, top, local) {
    const node = byId.get(id);
    const children = node?.collapsed ? [] : (kids.get(id) || []);
    if (!children.length) {
      local.set(id, { x: depth * 248, y: top });
      return 80;
    }
    let cursor = top;
    for (const child of children) cursor += place(child, depth + 1, cursor, local);
    const first = local.get(children[0]);
    const last = local.get(children[children.length - 1]);
    local.set(id, { x: depth * 248, y: (first.y + last.y) / 2 });
    return cursor - top;
  }

  for (const root of roots) {
    const local = new Map();
    place(root.id, 0, 0, local);
    const laid = local.get(root.id);
    const dx = root.x - laid.x;
    const dy = root.y - laid.y;
    for (const [id, point] of local) positions.set(id, { x: point.x + dx, y: point.y + dy });
  }
  return positions;
}

export function portOnRect(bounds, toward) {
  const cx = bounds.x + bounds.w / 2;
  const cy = bounds.y + bounds.h / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return {
      x: dx >= 0 ? bounds.x + bounds.w : bounds.x,
      y: cy,
      side: dx >= 0 ? "e" : "w",
    };
  }
  return {
    x: cx,
    y: dy >= 0 ? bounds.y + bounds.h : bounds.y,
    side: dy >= 0 ? "s" : "n",
  };
}

export function connectorGeometry(fromItem, toItem, route = "straight") {
  const a = itemBounds(fromItem);
  const b = itemBounds(toItem);
  const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const start = portOnRect(a, bc);
  const end = portOnRect(b, ac);
  let points;
  if (route === "elbow") {
    const midX = (start.x + end.x) / 2;
    if (start.side === "e" || start.side === "w") {
      points = [[start.x, start.y], [midX, start.y], [midX, end.y], [end.x, end.y]];
    } else {
      const midY = (start.y + end.y) / 2;
      points = [[start.x, start.y], [start.x, midY], [end.x, midY], [end.x, end.y]];
    }
  } else {
    points = [[start.x, start.y], [end.x, end.y]];
  }
  const d = points.map((point, index) => `${index ? "L" : "M"} ${point[0]} ${point[1]}`).join(" ");
  const mid = points[Math.floor((points.length - 1) / 2)];
  const next = points[Math.min(points.length - 1, Math.floor((points.length - 1) / 2) + 1)];
  return {
    points,
    d,
    start,
    end,
    labelAt: { x: (mid[0] + next[0]) / 2, y: (mid[1] + next[1]) / 2 },
  };
}

export function hitPolyline(points, x, y, pad) {
  for (let i = 1; i < points.length; i += 1) {
    if (distToSeg(x, y, points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]) <= pad) return true;
  }
  return false;
}

export function alignItems(items, mode) {
  const boxes = items.map((item) => ({ item, bounds: itemBounds(item) }));
  if (boxes.length < 2) return items;
  const left = Math.min(...boxes.map((box) => box.bounds.x));
  const right = Math.max(...boxes.map((box) => box.bounds.x + box.bounds.w));
  const top = Math.min(...boxes.map((box) => box.bounds.y));
  const bottom = Math.max(...boxes.map((box) => box.bounds.y + box.bounds.h));
  const midX = (left + right) / 2;
  const midY = (top + bottom) / 2;
  return boxes.map(({ item, bounds }) => {
    let dx = 0;
    let dy = 0;
    if (mode === "left") dx = left - bounds.x;
    if (mode === "right") dx = right - (bounds.x + bounds.w);
    if (mode === "hcenter") dx = midX - (bounds.x + bounds.w / 2);
    if (mode === "top") dy = top - bounds.y;
    if (mode === "bottom") dy = bottom - (bounds.y + bounds.h);
    if (mode === "vcenter") dy = midY - (bounds.y + bounds.h / 2);
    return translateItem(item, dx, dy);
  });
}

export function distributeItems(items, axis) {
  if (items.length < 3) return items;
  const boxes = items.map((item) => ({ item, bounds: itemBounds(item) }))
    .sort((a, b) => (axis === "x" ? a.bounds.x - b.bounds.x : a.bounds.y - b.bounds.y));
  const first = boxes[0].bounds;
  const last = boxes[boxes.length - 1].bounds;
  const span = axis === "x" ? last.x - first.x : last.y - first.y;
  const step = span / (boxes.length - 1);
  return boxes.map(({ item, bounds }, index) => {
    if (index === 0 || index === boxes.length - 1) return item;
    if (axis === "x") return translateItem(item, first.x + step * index - bounds.x, 0);
    return translateItem(item, 0, first.y + step * index - bounds.y);
  });
}

export function snapOffset(bounds, others, threshold) {
  let dx = 0;
  let dy = 0;
  let bestX = threshold + 0.01;
  let bestY = threshold + 0.01;
  const xs = [bounds.x, bounds.x + bounds.w / 2, bounds.x + bounds.w];
  const ys = [bounds.y, bounds.y + bounds.h / 2, bounds.y + bounds.h];
  for (const other of others) {
    const ox = [other.x, other.x + other.w / 2, other.x + other.w];
    const oy = [other.y, other.y + other.h / 2, other.y + other.h];
    for (const left of xs) {
      for (const right of ox) {
        const dist = Math.abs(right - left);
        if (dist < bestX) {
          bestX = dist;
          dx = right - left;
        }
      }
    }
    for (const top of ys) {
      for (const bottom of oy) {
        const dist = Math.abs(bottom - top);
        if (dist < bestY) {
          bestY = dist;
          dy = bottom - top;
        }
      }
    }
  }
  if (bestX > threshold) dx = 0;
  if (bestY > threshold) dy = 0;
  const guides = [];
  if (dx) guides.push({ vertical: true, x: bounds.x + dx });
  if (dy) guides.push({ vertical: false, y: bounds.y + dy });
  return { dx, dy, guides };
}
