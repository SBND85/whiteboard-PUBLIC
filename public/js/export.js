import { itemBounds, unionBounds } from "./geometry.js";
import { connectorGeometry } from "./layout.js";

export async function renderBoardCanvas(doc, items, edges) {
  const list = [...items.values()].filter((item) => !item.hidden);
  const bounds = unionBounds(list) || { x: 0, y: 0, w: 640, h: 360 };
  const pad = 56;
  const scale = 2;
  const width = Math.max(320, Math.ceil(bounds.w + pad * 2));
  const height = Math.max(240, Math.ceil(bounds.h + pad * 2));
  const canvas = doc.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot export the board.");
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.translate(pad - bounds.x, pad - bounds.y);
  const images = new Map();
  await Promise.all(list.filter((item) => item.type === "image" && item.src).map(async (item) => {
    const image = await loadImage(doc, item.src);
    images.set(item.id, image);
  }));
  const highlighters = list.filter((item) => item.type === "stroke" && item.pen === "highlighter");
  const rest = list.filter((item) => !(item.type === "stroke" && item.pen === "highlighter"))
    .sort((a, b) => (a.z || 0) - (b.z || 0));
  for (const item of rest) drawItem(ctx, item, images);
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  for (const item of highlighters) drawItem(ctx, item, images);
  ctx.restore();
  for (const edge of edges.values()) drawEdge(ctx, edge, items);
  if (!list.length) {
    ctx.translate(bounds.x - pad, bounds.y - pad);
    ctx.fillStyle = "#6f6a62";
    ctx.font = "16px sans-serif";
    ctx.fillText("Empty board", 24, 36);
  }
  return canvas;
}

export function canvasToPngBlob(canvas) {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

export function canvasToJpegBytes(canvas, quality = 0.92) {
  const url = canvas.toDataURL("image/jpeg", quality);
  const base = url.split(",")[1] || "";
  const binary = atob(base);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function buildPdf(jpegBytes, imgW, imgH) {
  const pageW = 720;
  const pageH = Math.max(120, Math.round((pageW * imgH) / Math.max(1, imgW)));
  const chunks = [];
  const offsets = [0];
  let length = 0;
  const push = (bytes) => {
    chunks.push(bytes);
    length += bytes.length;
  };
  const text = (value) => push(new TextEncoder().encode(value));
  text("%PDF-1.4\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>`,
    null,
    null,
  ];
  const content = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`;
  objects[3] = `<< /Length ${content.length} >>\nstream\n${content}endstream`;
  objects[4] = `<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`;
  for (let i = 0; i < objects.length; i += 1) {
    offsets[i + 1] = length;
    text(`${i + 1} 0 obj\n`);
    if (i === 4) {
      text(objects[i]);
      push(jpegBytes);
      text("\nendstream\nendobj\n");
    } else {
      text(`${objects[i]}\nendobj\n`);
    }
  }
  const xref = length;
  text(`xref\n0 ${objects.length + 1}\n`);
  text("0000000000 65535 f \n");
  for (let i = 1; i <= objects.length; i += 1) {
    text(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  text(`trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  const out = new Uint8Array(length);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}

export function downloadBytes(doc, bytes, name, type) {
  const blob = new Blob([bytes], { type });
  const url = URL.createObjectURL(blob);
  const link = doc.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function loadImage(doc, src) {
  return new Promise((resolve, reject) => {
    const image = new doc.defaultView.Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not export an image on the board."));
    image.src = src;
  });
}

function drawItem(ctx, item, images) {
  if (item.type === "stroke") {
    drawStroke(ctx, item);
    return;
  }
  const bounds = itemBounds(item);
  if (item.type === "frame") {
    ctx.save();
    ctx.strokeStyle = "#c9b89a";
    ctx.lineWidth = 2;
    ctx.strokeRect(bounds.x, bounds.y, bounds.w, bounds.h);
    ctx.fillStyle = "rgba(255, 244, 214, 0.45)";
    ctx.fillRect(bounds.x, bounds.y, bounds.w, 28);
    ctx.fillStyle = "#6f6a62";
    ctx.font = "14px sans-serif";
    ctx.fillText(item.text || "Frame", bounds.x + 8, bounds.y + 18);
    ctx.restore();
    return;
  }
  if (item.type === "shape") {
    drawShape(ctx, item, bounds);
    return;
  }
  if (item.type === "image" && images.get(item.id)) {
    ctx.drawImage(images.get(item.id), bounds.x, bounds.y, bounds.w, bounds.h);
    return;
  }
  if (item.type === "sticky" || item.type === "node" || item.type === "text") {
    ctx.save();
    if (item.type !== "text") {
      roundRect(ctx, bounds.x, bounds.y, bounds.w, bounds.h, 12);
      ctx.fillStyle = item.fill && item.fill !== "none" ? item.fill : "#ffe38a";
      ctx.fill();
    }
    ctx.fillStyle = item.color || "#1d1c1a";
    ctx.font = `${item.size || 18}px sans-serif`;
    wrapText(ctx, item.text || "", bounds.x + 10, bounds.y + (item.size || 18) + 8, Math.max(20, bounds.w - 20), (item.size || 18) + 4);
    ctx.restore();
  }
}

function drawStroke(ctx, item) {
  const points = item.points || [];
  if (points.length < 2) return;
  const lookSoft = item.pen === "felt";
  ctx.save();
  ctx.globalAlpha = item.opacity == null ? 1 : item.opacity;
  ctx.lineCap = item.pen === "highlighter" ? "butt" : item.pen === "marker" ? "square" : "round";
  ctx.lineJoin = item.pen === "highlighter" ? "bevel" : "round";
  ctx.strokeStyle = item.color || "#1d1c1a";
  if (lookSoft) {
    ctx.globalAlpha *= 0.35;
    ctx.lineWidth = (item.size || 4) * 1.8;
    trace(ctx, points);
    ctx.stroke();
    ctx.globalAlpha = item.opacity == null ? 0.9 : item.opacity;
  }
  ctx.lineWidth = item.size || 2.4;
  trace(ctx, points);
  ctx.stroke();
  ctx.restore();
}

function trace(ctx, points) {
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length - 1; i += 1) {
    const midX = (points[i][0] + points[i + 1][0]) / 2;
    const midY = (points[i][1] + points[i + 1][1]) / 2;
    ctx.quadraticCurveTo(points[i][0], points[i][1], midX, midY);
  }
  const end = points[points.length - 1];
  ctx.lineTo(end[0], end[1]);
}

function drawShape(ctx, item, bounds) {
  ctx.save();
  ctx.lineWidth = item.size || 2;
  ctx.strokeStyle = item.color || "#1d1c1a";
  ctx.fillStyle = !item.fill || item.fill === "none" ? "rgba(0,0,0,0)" : item.fill;
  if (item.kind === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(bounds.x + bounds.w / 2, bounds.y + bounds.h / 2, bounds.w / 2, bounds.h / 2, 0, 0, Math.PI * 2);
    if (item.fill && item.fill !== "none") ctx.fill();
    ctx.stroke();
  } else if (item.kind === "line" || item.kind === "arrow") {
    ctx.beginPath();
    ctx.moveTo(item.x, item.y);
    ctx.lineTo(item.x + item.w, item.y + item.h);
    ctx.stroke();
    if (item.kind === "arrow") drawArrowHead(ctx, item.x, item.y, item.x + item.w, item.y + item.h, item.color || "#1d1c1a");
  } else {
    roundRect(ctx, bounds.x, bounds.y, bounds.w, bounds.h, 4);
    if (item.fill && item.fill !== "none") ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawEdge(ctx, edge, items) {
  const from = items.get(edge.from);
  const to = items.get(edge.to);
  if (!from || !to) return;
  ctx.save();
  ctx.strokeStyle = edge.color || "#8d877c";
  ctx.fillStyle = edge.color || "#8d877c";
  ctx.lineWidth = 2;
  if ((edge.kind || "mind") === "connector") {
    const geometry = connectorGeometry(from, to, edge.route || "straight");
    ctx.beginPath();
    geometry.points.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point[0], point[1]);
      else ctx.lineTo(point[0], point[1]);
    });
    ctx.stroke();
    if (edge.arrow !== false) {
      const a = geometry.points[geometry.points.length - 2];
      const b = geometry.points[geometry.points.length - 1];
      drawArrowHead(ctx, a[0], a[1], b[0], b[1], edge.color || "#8d877c");
    }
    if (edge.label) {
      ctx.font = "13px sans-serif";
      ctx.fillText(edge.label, geometry.labelAt.x + 4, geometry.labelAt.y - 4);
    }
  } else {
    const a = itemBounds(from);
    const b = itemBounds(to);
    ctx.beginPath();
    ctx.moveTo(a.x + a.w, a.y + a.h / 2);
    ctx.bezierCurveTo(a.x + a.w + 40, a.y + a.h / 2, b.x - 40, b.y + b.h / 2, b.x, b.y + b.h / 2);
    ctx.stroke();
    if (edge.label) {
      ctx.font = "13px sans-serif";
      ctx.fillText(edge.label, (a.x + a.w + b.x) / 2, (a.y + b.y) / 2);
    }
  }
  ctx.restore();
}

function drawArrowHead(ctx, x1, y1, x2, y2, color) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const size = 12;
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - Math.cos(angle - 0.4) * size, y2 - Math.sin(angle - 0.4) * size);
  ctx.lineTo(x2 - Math.cos(angle + 0.4) * size, y2 - Math.sin(angle + 0.4) * size);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  const lines = String(text || "").split("\n");
  let cursor = y;
  for (const line of lines) {
    let rest = line;
    if (!rest) {
      cursor += lineHeight;
      continue;
    }
    while (rest.length) {
      let take = rest.length;
      while (take > 1 && ctx.measureText(rest.slice(0, take)).width > maxWidth) take -= 1;
      ctx.fillText(rest.slice(0, take), x, cursor);
      rest = rest.slice(take);
      cursor += lineHeight;
    }
  }
}
