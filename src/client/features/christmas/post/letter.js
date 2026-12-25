import { clean, wrap, blank } from "../wish.js";

const key = "lvtushouji:night-post:2026:v1";
export const sayings = [
  "愿你走过的每一程，都有星光。",
  "希望下一场初雪，我们能一起看。",
  "新的一年，去看想看的海，去见想念的人。",
  "记得抬头，今晚有颗星星为你而亮。",
];
export const emptyLetter = { ...blank, to: "", tone: 0, shape: 2 };
export function validate(letter) {
  const wish = clean(letter);
  if (!wish || typeof letter.to !== "string" || letter.to.length > 12) return null;
  return { ...wish, to: letter.to.trim() };
}
export function restore() {
  try {
    return validate(JSON.parse(localStorage.getItem(key)));
  } catch {
    return null;
  }
}
export function persist(letter) {
  try {
    if (letter) localStorage.setItem(key, JSON.stringify(letter));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

// Render the same paper, postmark, live tree and message into one local PNG.
export async function printLetter(capture, letter, stationery) {
  const paper = document.createElement("canvas");
  paper.width = 1440;
  paper.height = 1920;
  const ctx = paper.getContext("2d");
  ctx.drawImage(capture(1230, 951), 105, 438);
  // Copy the WebGL pixels before waiting for a cold paper texture.
  await stationery.decode();
  ctx.globalCompositeOperation = "destination-over";
  ctx.drawImage(stationery, 0, 0, paper.width, paper.height);
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "#a42927";
  ctx.font = "bold 35px Georgia, serif";
  ctx.fillText("NIGHT POST    /    25 DEC 2026", 102, 144);
  ctx.fillStyle = "#162e32";
  ctx.font = 'bold 77px "STKaiti","KaiTi",serif';
  ctx.fillText("致 " + (letter.to || "未来的自己"), 100, 316, 720);
  ctx.font = '52px "KaiTi","Songti SC",serif';
  const lines = wrap(ctx, letter.words, 1225);
  lines.forEach((line, i) => ctx.fillText(line, 104, 1503 + i * 78));
  ctx.font = '44px "KaiTi","Songti SC",serif';
  ctx.textAlign = "right";
  ctx.fillText("—— " + (letter.name || "星际旅人"), 1330, 1780);
  ctx.fillStyle = "#8d4836";
  ctx.textAlign = "left";
  ctx.font = '32px "Songti SC",serif';
  ctx.fillText("旅途手记　·　星夜邮局", 104, 1800);
  return new Promise((ok, fail) =>
    paper.toBlob((blob) => (blob ? ok(blob) : fail(Error("无法生成图片"))), "image/png"),
  );
}
