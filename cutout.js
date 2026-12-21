import { FilesetResolver, ImageSegmenter } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";

const WASM_BASE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite";

let segmenterPromise = null;

async function createSegmenter() {
  const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
  const options = (delegate) => ({
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: "IMAGE",
    outputCategoryMask: true,
  });
  try {
    return await ImageSegmenter.createFromOptions(fileset, options("GPU"));
  } catch {
    return await ImageSegmenter.createFromOptions(fileset, options("CPU"));
  }
}

export function getSegmenter() {
  if (!segmenterPromise) {
    segmenterPromise = createSegmenter().catch((err) => {
      segmenterPromise = null;
      throw err;
    });
  }
  return segmenterPromise;
}

function erode(b, w, h) {
  const out = new Uint8Array(b.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let alive = 1;
      for (let dy = -1; dy <= 1 && alive; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h || !b[ny * w + nx]) {
            alive = 0;
            break;
          }
        }
      }
      out[y * w + x] = alive;
    }
  }
  return out;
}

function dilate(b, w, h) {
  const out = new Uint8Array(b.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!b[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < w && ny < h) out[ny * w + nx] = 1;
        }
      }
    }
  }
  return out;
}

function keepLargest(b, w, h) {
  const seen = new Uint8Array(b.length);
  let best = null;
  let bestSize = 0;
  const stack = [];
  for (let start = 0; start < b.length; start++) {
    if (!b[start] || seen[start]) continue;
    const comp = [];
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop();
      comp.push(i);
      const x = i % w;
      const y = (i / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (b[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    if (comp.length > bestSize) {
      bestSize = comp.length;
      best = comp;
    }
  }
  const out = new Uint8Array(b.length);
  if (best) for (const i of best) out[i] = 1;
  return out;
}

function fillHoles(b, w, h) {
  const seen = new Uint8Array(b.length);
  const stack = [];
  const push = (x, y) => {
    const i = y * w + x;
    if (!b[i] && !seen[i]) {
      seen[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    push(0, y);
    push(w - 1, y);
  }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b[i] || !seen[i] ? 1 : 0;
  return out;
}

function maskToCanvas(b, w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < b.length; i++) {
    const v = b[i] * 255;
    img.data[4 * i] = v;
    img.data[4 * i + 1] = v;
    img.data[4 * i + 2] = v;
    img.data[4 * i + 3] = v;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function cropToAlpha(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const data = canvas.getContext("2d").getImageData(0, 0, w, h).data;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[4 * (y * w + x) + 3] > 10) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) throw new Error("no head found in the photo");
  const pad = Math.round(0.06 * Math.max(maxX - minX, maxY - minY));
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(w - 1, maxX + pad);
  maxY = Math.min(h - 1, maxY + pad);
  const out = document.createElement("canvas");
  out.width = maxX - minX + 1;
  out.height = maxY - minY + 1;
  const ctx = out.getContext("2d");
  ctx.drawImage(canvas, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

export async function cutoutHead(bitmap) {
  const segmenter = await getSegmenter();
  const result = segmenter.segment(bitmap);
  const masks = result.confidenceMasks;
  if (!masks || masks.length < 4) throw new Error("segmenter returned no masks");
  const mw = masks[0].width;
  const mh = masks[0].height;
  const hair = masks[1].getAsFloat32Array();
  const face = masks[3].getAsFloat32Array();
  const n = mw * mh;
  let b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = Math.max(hair[i], face[i]) > 0.5 ? 1 : 0;
  b = erode(b, mw, mh);
  b = dilate(b, mw, mh);
  b = keepLargest(b, mw, mh);
  b = fillHoles(b, mw, mh);
  const maskCanvas = maskToCanvas(b, mw, mh);

  const tmp = document.createElement("canvas");
  tmp.width = bitmap.width;
  tmp.height = bitmap.height;
  const ctx = tmp.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0);
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(maskCanvas, 0, 0, mw, mh, 0, 0, bitmap.width, bitmap.height);
  return cropToAlpha(tmp);
}

export function cutoutEllipse(bitmap, rect) {
  const w = bitmap.width;
  const h = bitmap.height;
  const full = document.createElement("canvas");
  full.width = w;
  full.height = h;
  const ctx = full.getContext("2d");
  ctx.drawImage(bitmap, 0, 0);
  const mask = document.createElement("canvas");
  mask.width = w;
  mask.height = h;
  const mctx = mask.getContext("2d");
  mctx.filter = "blur(10px)";
  mctx.fillStyle = "#fff";
  mctx.beginPath();
  mctx.ellipse(rect.x + rect.w / 2, rect.y + rect.h / 2, rect.w / 2, rect.h / 2, 0, 0, Math.PI * 2);
  mctx.fill();
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(mask, 0, 0);
  return cropToAlpha(full);
}