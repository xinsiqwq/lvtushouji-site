"""Build self-hosted static WOFF2 font subsets into public/fonts/.

Usage:
  uv run --with fonttools==4.66.1 --with brotli python scripts/build-fonts.py
"""
from __future__ import annotations

import hashlib
import io
import os
import re
import shutil
import tempfile
import urllib.request
from collections import Counter
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / ".cache" / "fonts"
OUT_DIR = ROOT / "public" / "fonts"

FONT_SRC_DIR = Path(os.environ.get("FONT_SRC_DIR", str(CACHE_DIR)))
SANS_SOURCE = Path(os.environ.get("NOTO_SANS_SC_TTF", str(FONT_SRC_DIR / "NotoSansSC.original.ttf")))
OFL_SOURCE = Path(os.environ.get("NOTO_OFL_TXT", str(FONT_SRC_DIR / "NotoSansSC-OFL.txt")))


FONT_URLS = {
    "Inter[opsz,wght].ttf": [
        "https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/inter/Inter%5Bopsz%2Cwght%5D.ttf",
        "https://raw.githubusercontent.com/google/fonts/main/ofl/inter/Inter%5Bopsz%2Cwght%5D.ttf",
    ],
    "JetBrainsMono[wght].ttf": [
        "https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/jetbrainsmono/JetBrainsMono%5Bwght%5D.ttf",
        "https://raw.githubusercontent.com/google/fonts/main/ofl/jetbrainsmono/JetBrainsMono%5Bwght%5D.ttf",
    ],
    "NotoSerifSC[wght].ttf": [
        "https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/notoserifsc/NotoSerifSC%5Bwght%5D.ttf",
        "https://raw.githubusercontent.com/google/fonts/main/ofl/notoserifsc/NotoSerifSC%5Bwght%5D.ttf",
    ],
}

CORE_UI_COPY = """
旅途手记 把走过的山海，和看过的夜空收进一册。
个人门面 旅图 观星台 密匣 实验馆 整理台
首页 实时星图 文件密匣 实验室 后台 管理
切换至浅色模式 切换至深色模式 当前 跟随系统 浅色 深色 固定
沿途回放 暂停 继续 回望此地当夜星空 查看当夜星空
输入六位提取口令 校验 提取 下载 剩余次数 过期时间 附言 二维码
这一页暂时没能顺利打开 可以刷新重试 或先回到首页看看别的记录 重试 返回首页 页面走丢了 回到首页
光圈 快门 焦段 感光度 经度 纬度 海拔 拍摄时间 未定位 待定位 公开 私密
年月日时分秒东西南北零一二三四五六七八九十百千万
"""


def ensure_cached_font(filename: str) -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    target = CACHE_DIR / filename
    if target.exists() and target.stat().st_size > 10_000:
        print(f"Using cached {filename} ({target.stat().st_size / 1024:.1f} KB)", flush=True)
        return target
    tmp = CACHE_DIR / f"{filename}.part"
    last_err: Exception | None = None
    for url in FONT_URLS[filename]:
        try:
            print(f"Downloading {filename} from {url} ...", flush=True)
            req = urllib.request.Request(url, headers={"User-Agent": "lvtushouji-font-builder/1.0"})
            with urllib.request.urlopen(req, timeout=60) as resp, tmp.open("wb") as out:
                while True:
                    chunk = resp.read(256 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
            tmp.replace(target)
            print(f"Downloaded {filename} ({target.stat().st_size / 1024:.1f} KB)", flush=True)
            return target
        except Exception as exc:
            last_err = exc
            tmp.unlink(missing_ok=True)
    raise RuntimeError(f"Failed to download {filename}: {last_err}")


def format_unicode_range(codepoints: set[int]) -> str:
    if not codepoints:
        return ""
    sorted_cps = sorted(codepoints)
    ranges: list[str] = []
    start = prev = sorted_cps[0]
    for cp in sorted_cps[1:]:
        if cp == prev + 1:
            prev = cp
        else:
            ranges.append(f"U+{start:04X}" if start == prev else f"U+{start:04X}-{prev:04X}")
            start = prev = cp
    ranges.append(f"U+{start:04X}" if start == prev else f"U+{start:04X}-{prev:04X}")
    return ", ".join(ranges)


def make_options() -> subset.Options:
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.hinting = False
    opts.recalc_timestamp = False
    opts.layout_features = ["*"]
    opts.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
    return opts


def collect_core_cjk() -> set[int]:
    # Always include entry pages and navigation. Further down the feature tree
    # count recurring UI glyphs instead of padding the core with documentation.
    client = ROOT / "src" / "client"
    common = set(CORE_UI_COPY)
    frequency: Counter[str] = Counter()
    for path in client.rglob("*.ts*"):
        if path.suffix not in {".ts", ".tsx"}:
            continue
        rel = path.relative_to(client).as_posix()
        text = path.read_text(encoding="utf-8")
        glyphs = re.findall(r"[一-鿿]", re.sub(r"/\*.*?\*/|//[^\n]*", "", text, flags=re.S))
        if (rel.startswith(("components/", "features/home/", "features/toolkit/"))
                or path.name.endswith("Page.tsx")):
            common.update(glyphs)
        frequency.update(glyphs)
    common.update(ch for ch, count in frequency.items() if count >= 3)
    return {ord(ch) for ch in common if 0x4E00 <= ord(ch) <= 0x9FFF}


def base_non_cjk_points() -> set[int]:
    pts = set(range(0x0020, 0x007F))
    pts |= set(range(0x00A0, 0x0100))
    pts |= set(range(0x2000, 0x2070))
    pts |= set(range(0x2190, 0x21A0))
    pts |= set(range(0x3000, 0x3040))
    pts |= set(range(0xFF00, 0xFFF0))
    pts |= set(map(ord, "°′″×÷±≈≠≤≥•·—…€£¥©®™"))
    return pts


def instantiate_static(source_font: TTFont, axes: dict[str, float]) -> TTFont:
    return instantiateVariableFont(
        source_font, axes, inplace=False, updateFontNames=True
    )


def subset_to_woff2(
    static_font: bytes,
    codepoints: set[int],
    dest: Path,
    verify_tnum: bool = False,
) -> set[int]:
    font = TTFont(io.BytesIO(static_font), recalcTimestamp=False)
    opts = make_options()
    sub = subset.Subsetter(options=opts)
    sub.populate(unicodes=codepoints)
    sub.subset(font)

    if verify_tnum:
        gsub = font.get("GSUB")
        tags = (
            {rec.FeatureTag for rec in gsub.table.FeatureList.FeatureRecord}
            if gsub and gsub.table.FeatureList
            else set()
        )
        if "tnum" not in tags:
            raise RuntimeError(f"Expected OpenType 'tnum' feature in {dest.name}, found: {sorted(tags)}")

    # Preserve nameIDs 13/14 (OFL license)
    name_ids = {rec.nameID for rec in font["name"].names}
    if 13 not in name_ids or 14 not in name_ids:
        raise RuntimeError(f"License nameIDs 13/14 missing from {dest.name}: {sorted(name_ids)}")

    subset.save_font(font, str(dest), opts)
    if dest.read_bytes()[:4] != b"wOF2":
        raise RuntimeError(f"{dest.name} did not serialize with WOFF2 magic bytes")

    actual_cmap = set(font.getBestCmap().keys())
    return actual_cmap & codepoints


def verify_output(out_dir: Path) -> None:
    woff2_files = sorted(out_dir.glob("*.woff2"))
    if not woff2_files:
        raise RuntimeError("No .woff2 files generated")
    css_text = (out_dir / "fonts.css").read_text(encoding="utf-8")
    css_urls = re.findall(r"url\('/fonts/([^']+)'\)\s+format\('woff2'\)", css_text)
    if "http://" in css_text or "https://" in css_text:
        raise RuntimeError("External font URL found in fonts.css")
    if sorted(css_urls) != [p.name for p in woff2_files]:
        raise RuntimeError("Mismatch between fonts.css URLs and generated .woff2 files")
    if not (out_dir / "OFL.txt").exists():
        raise RuntimeError("Missing OFL.txt in public/fonts/")

    for p in woff2_files:
        header = p.read_bytes()[:4]
        if header != b"wOF2":
            raise RuntimeError(f"{p.name}: invalid magic {header!r}, expected b'wOF2'")
        tf = TTFont(p)
        if tf.flavor != "woff2":
            raise RuntimeError(f"{p.name}: TTFont.flavor={tf.flavor!r}, expected 'woff2'")
        name_ids = {rec.nameID for rec in tf["name"].names}
        if 13 not in name_ids or 14 not in name_ids:
            raise RuntimeError(f"{p.name}: missing OFL nameIDs 13/14")
        if p.name.startswith("inter-"):
            gsub = tf.get("GSUB")
            tags = (
                {rec.FeatureTag for rec in gsub.table.FeatureList.FeatureRecord}
                if gsub and gsub.table.FeatureList
                else set()
            )
            if "tnum" not in tags:
                raise RuntimeError(f"{p.name}: missing 'tnum' in GSUB")
    print(f"Verified {len(woff2_files)} genuine WOFF2 files (magic=wOF2, flavor=woff2, OFL+tnum ok)", flush=True)


def build(out: Path) -> None:
    inter = ensure_cached_font("Inter[opsz,wght].ttf")
    mono = ensure_cached_font("JetBrainsMono[wght].ttf")
    serif = ensure_cached_font("NotoSerifSC[wght].ttf")
    shutil.copyfile(OFL_SOURCE if OFL_SOURCE.exists() else OUT_DIR / "OFL.txt", out / "OFL.txt")
    css = ["/* Self-hosted static WOFF2 font subsets generated by scripts/build-fonts.py */", ""]
    core = collect_core_cjk() | base_non_cjk_points()
    latin = set(range(0x20, 0x7F)) | set(range(0x2000, 0x2070)) | set(range(0x2190, 0x21A0))
    latin |= set(map(ord, "·—…°′″×÷±≈≠≤≥€£¥©®™•"))

    for family, prefix, source, weights in [
        ("Inter", "inter", inter, (400, 500, 600)),
        ("JetBrains Mono", "jetbrains-mono", mono, (400, 500)),
        ("Noto Sans SC", "noto-sans-sc", SANS_SOURCE, (400, 500, 600)),
        ("Noto Serif SC", "noto-serif-sc", serif, (400, 500, 600)),
    ]:
        src = TTFont(source, recalcTimestamp=False)
        cmap = set(src.getBestCmap())
        if prefix.startswith("noto-"):
            remaining = sorted(cp for cp in cmap - core if 0x4E00 <= cp <= 0x9FFF)
            slices = [("-core", core & cmap)]
            for i in range(0, len(remaining), 1000):
                slices.append((f"-ext-{i // 1000 + 1:02d}", set(remaining[i:i + 1000])))
        else:
            limit = 0x0180 if prefix == "inter" else 0x0100
            slices = [("", latin | set(range(0x00A0, limit)))]

        for weight in weights:
            axes = {"wght": weight}
            if prefix == "inter":
                axes["opsz"] = 14
            # Reopen a lazy copy per slice instead of deep-copying every CJK glyph.
            static = io.BytesIO()
            instantiate_static(src, axes).save(static)
            for suffix, points in slices:
                stem = f"{prefix}-{weight}{suffix}"
                temp = out / f"{stem}.woff2"
                covered = subset_to_woff2(static.getvalue(), points, temp, verify_tnum=prefix == "inter")
                digest = hashlib.sha256(temp.read_bytes()).hexdigest()[:8]
                name = f"{stem}.{digest}.woff2"
                temp.rename(out / name)
                css.append(
                    f"@font-face {{\n"
                    f"  font-family: '{family}';\n"
                    f"  font-style: normal;\n"
                    f"  font-weight: {weight};\n"
                    f"  font-display: swap;\n"
                    f"  src: url('/fonts/{name}') format('woff2');\n"
                    f"  unicode-range: {format_unicode_range(covered)};\n"
                    f"}}\n"
                )
            print(f"Built {family} {weight}: {len(slices)} slices, {len(slices[0][1])} core cps", flush=True)
        src.close()
    (out / "fonts.css").write_text("\n".join(css), encoding="utf-8", newline="\n")
    verify_output(out)


def main() -> None:
    if not SANS_SOURCE.exists():
        raise FileNotFoundError(f"Missing {SANS_SOURCE} (set NOTO_SANS_SC_TTF or FONT_SRC_DIR)")
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=CACHE_DIR) as directory:
        out = Path(directory)
        build(out)
        assets = {p.name for p in out.glob("*.woff2")}
        index = ROOT / "index.html"
        html = index.read_text(encoding="utf-8")
        # Home CJK preloads are generated independently by home-assets.py.
        for stem in ("inter-400", "inter-500"):
            name, = out.glob(f"{stem}.*.woff2")
            pattern = rf'(<link rel="preload" as="font" [^>]*href="/fonts/){stem}(?:\.[0-9a-f]{{8}})?\.woff2"'
            html, count = re.subn(pattern, rf'\g<1>{name.name}"', html)
            if count != 1:
                raise RuntimeError(f"Expected exactly one preload for {stem}")
        for name in sorted(assets) + ["OFL.txt", "fonts.css"]:
            (out / name).replace(OUT_DIR / name)
        index.write_text(html, encoding="utf-8", newline="\n")
        for old in OUT_DIR.glob("*.woff2"):
            if old.name not in assets:
                old.unlink()


if __name__ == "__main__":
    main()
