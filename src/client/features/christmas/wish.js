export const tones = [
  { name: "莓果红", color: "#e82a44" },
  { name: "琥珀金", color: "#ffae32" },
  { name: "极光绿", color: "#13c7a3" },
  { name: "冰川蓝", color: "#479aff" },
  { name: "紫丁香", color: "#b78afa" },
];
export const places = ["左枝", "中央", "右枝"];
export const shapes = ["星星", "圆球", "爱心"];
export const blank = { name: "", words: "", shape: 0, tone: 2, place: 1 };
const key = "lvtushouji:christmas-wish:2026:v1";
export function clean(value) {
  if (!value || typeof value !== "object") return null;
  const { name, words, shape, tone, place } = value;
  if (
    typeof name !== "string" ||
    typeof words !== "string" ||
    !words.trim() ||
    words.length > 48 ||
    name.length > 8
  )
    return null;
  if (![shape, tone, place].every(Number.isInteger) || !shapes[shape] || !tones[tone] || !places[place])
    return null;
  return { name: name.trim(), words: words.trim().replace(/\s+/gu, " "), shape, tone, place };
}
export function readWish() {
  try {
    return clean(JSON.parse(localStorage.getItem(key)));
  } catch {
    return null;
  }
}
export function writeWish(value) {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function wrap(ctx, words, width) {
  const lines = [];
  let line = "";
  for (const ch of words) {
    if (line && ctx.measureText(line + ch).width > width) {
      lines.push(line);
      line = "";
    }
    line += ch;
  }
  lines.push(line);
  return lines;
}

// The pixels are copied immediately after rendering. No persistent drawing
// buffer or external canvas, and no web request with the visitor's text.
export function postcard(source, wish) {
  const page = document.createElement("canvas");
  const w = (page.width = Math.min(2400, Math.max(1080, source.width)));
  const h = Math.round((w * source.height) / source.width);
  const ctx = page.getContext("2d");
  const font = Math.round(w * 0.033);
  ctx.font = font + 'px "Songti SC", "Microsoft YaHei", serif';
  const lines = wrap(ctx, wish.words, w * 0.86);
  page.height = h + Math.round(font * (4.7 + lines.length * 1.52));
  ctx.fillStyle = "#0c101c";
  ctx.fillRect(0, 0, w, page.height);
  ctx.drawImage(source, 0, 0, w, h);
  ctx.fillStyle = "#d8b276";
  ctx.fillRect(0, h, w, 2);
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#fff1d8";
  ctx.font = font + 'px "Songti SC", "Microsoft YaHei", serif';
  lines.forEach((s, i) => ctx.fillText(s, 0.065 * w, h + font * (1.86 + i * 1.52)));
  ctx.fillStyle = "#f5ca8b";
  ctx.font = "500 " + font * 0.65 + 'px "Microsoft YaHei", sans-serif';
  ctx.fillText(wish.name || "星际旅人", 0.065 * w, page.height - font * 1.55);
  ctx.textAlign = "right";
  ctx.fillText("旅途手记   /   CHRISTMAS  2026", 0.935 * w, page.height - font * 1.55);
  return new Promise((resolve, reject) => {
    page.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("PNG encoding failed"))),
      "image/png",
    );
  });
}
