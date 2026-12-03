"""Build high-precision self-hosted offline vector basemap into public/atlas/basemap-v1.json.

Sources:
  - Natural Earth Vector (public domain): coastlines/land, lakes, rivers, non-China land borders, geographic regions
  - Aliyun DataV GeoAtlas (100000 / 100000_full): standard China national & provincial contours

Usage:
  uv run --with shapely python scripts/build-atlas-basemap.py
"""
from __future__ import annotations

import json
import math
import urllib.request
from pathlib import Path
from typing import Any

from shapely import make_valid
from shapely.geometry import GeometryCollection, LineString, MultiLineString, MultiPolygon, Polygon, mapping, shape
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / ".cache" / "atlas"
OUT_PATH = ROOT / "public" / "atlas" / "basemap-v1.json"

SOURCES = {
    "ne_50m_land.geojson": "https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_50m_land.geojson",
    "ne_110m_borders.geojson": "https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_110m_admin_0_boundary_lines_land.geojson",
    "ne_50m_lakes.geojson": "https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_50m_lakes.geojson",
    "ne_50m_rivers.geojson": "https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_50m_rivers_lake_centerlines.geojson",
    "ne_50m_regions.geojson": "https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_50m_geography_regions_polys.geojson",
    "cn_outer.json": "https://geo.datav.aliyun.com/areas_v3/bound/100000.json",
    "cn_full.json": "https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json",
}

PLACE_ANCHORS: list[tuple[str, float, float, int, str]] = [
    # (name, lng, lat, min_zoom, role)
    ("北京", 116.407, 39.904, 2, "city"),
    ("上海", 121.474, 31.230, 3, "city"),
    ("成都", 104.066, 30.659, 3, "city"),
    ("拉萨", 91.117, 29.655, 3, "city"),
    ("乌鲁木齐", 87.618, 43.793, 3, "city"),
    ("西安", 108.948, 34.263, 4, "city"),
    ("广州", 113.264, 23.129, 4, "city"),
    ("哈尔滨", 126.642, 45.757, 4, "city"),
    ("昆明", 102.712, 25.041, 4, "city"),
    ("大理", 100.226, 25.592, 5, "city"),
    ("香格里拉", 99.706, 27.827, 5, "city"),
    ("林芝", 94.361, 29.649, 5, "city"),
    ("西宁", 101.779, 36.623, 4, "city"),
    ("敦煌", 94.662, 40.142, 5, "city"),
    ("喀什", 75.989, 39.468, 4, "city"),
    ("杭州", 120.155, 30.274, 5, "city"),
    ("厦门", 118.089, 24.479, 5, "city"),
    ("台北", 121.509, 25.044, 4, "city"),
    ("海口", 110.331, 20.032, 5, "city"),
    ("三亚", 109.512, 18.253, 5, "city"),
    ("呼和浩特", 111.671, 40.818, 5, "city"),
    ("珠穆朗玛峰", 86.925, 27.988, 4, "peak"),
    ("青海湖", 100.195, 36.890, 5, "nature"),
    ("纳木错", 90.617, 30.736, 5, "nature"),
    ("东京", 139.692, 35.690, 3, "city"),
    ("首尔", 126.978, 37.567, 4, "city"),
    ("新加坡", 103.820, 1.352, 3, "city"),
    ("曼谷", 100.502, 13.756, 4, "city"),
    ("加德满都", 85.324, 27.717, 5, "city"),
    ("伦敦", -0.128, 51.507, 2, "city"),
    ("巴黎", 2.352, 48.857, 3, "city"),
    ("苏黎世", 8.542, 47.377, 4, "city"),
    ("雷克雅未克", -21.942, 64.147, 3, "city"),
    ("开罗", 31.236, 30.044, 3, "city"),
    ("内罗毕", 36.822, -1.292, 3, "city"),
    ("纽约", -74.006, 40.713, 2, "city"),
    ("旧金山", -122.419, 37.775, 3, "city"),
    ("圣地亚哥", -70.669, -33.449, 3, "city"),
    ("悉尼", 151.209, -33.869, 2, "city"),
    ("皇后镇", 168.662, -45.031, 4, "city"),
]


def load_cached_json(filename: str, url: str) -> dict[str, Any]:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    target = CACHE_DIR / filename
    if target.exists() and target.stat().st_size > 1000:
        return json.loads(target.read_text(encoding="utf-8"))
    print(f"Downloading {filename} ...", flush=True)
    req = urllib.request.Request(url, headers={"User-Agent": "lvtushouji-atlas-builder/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read().decode("utf-8")
    target.write_text(raw, encoding="utf-8")
    return json.loads(raw)


def round_coords(coords: Any, precision: int = 3) -> Any:
    if isinstance(coords, (int, float)):
        return round(float(coords), precision)
    if isinstance(coords, list):
        if len(coords) >= 2 and isinstance(coords[0], (int, float)):
            return [round(float(coords[0]), precision), round(float(coords[1]), precision)]
        out = [round_coords(c, precision) for c in coords]
        return out
    return coords


def clean_ring(ring: list[list[float]]) -> list[list[float]]:
    if not ring:
        return []
    deduped = [ring[0]]
    for pt in ring[1:]:
        if pt[0] != deduped[-1][0] or pt[1] != deduped[-1][1]:
            deduped.append(pt)
    if len(deduped) >= 3 and deduped[0] != deduped[-1]:
        deduped.append(deduped[0])
    return deduped if len(deduped) >= 4 else []


def clean_geometry(geom_dict: dict[str, Any], precision: int = 3) -> dict[str, Any] | None:
    gtype = geom_dict.get("type")
    coords = round_coords(geom_dict.get("coordinates"), precision)
    if gtype == "Point":
        return {"type": "Point", "coordinates": coords}
    if gtype == "LineString":
        pts = []
        for pt in coords:
            if not pts or pt[0] != pts[-1][0] or pt[1] != pts[-1][1]:
                pts.append(pt)
        return {"type": "LineString", "coordinates": pts} if len(pts) >= 2 else None
    if gtype == "MultiLineString":
        lines = []
        for line in coords:
            pts = []
            for pt in line:
                if not pts or pt[0] != pts[-1][0] or pt[1] != pts[-1][1]:
                    pts.append(pt)
            if len(pts) >= 2:
                lines.append(pts)
        if not lines:
            return None
        return (
            {"type": "LineString", "coordinates": lines[0]}
            if len(lines) == 1
            else {"type": "MultiLineString", "coordinates": lines}
        )
    if gtype == "Polygon":
        rings = [r for r in (clean_ring(r) for r in coords) if r]
        return {"type": "Polygon", "coordinates": rings} if rings else None
    if gtype == "MultiPolygon":
        polys = []
        for poly in coords:
            rings = [r for r in (clean_ring(r) for r in poly) if r]
            if rings:
                polys.append(rings)
        if not polys:
            return None
        return (
            {"type": "Polygon", "coordinates": polys[0]}
            if len(polys) == 1
            else {"type": "MultiPolygon", "coordinates": polys}
        )
    return None


def safe_valid(geom: Any) -> Any:
    if geom.is_empty:
        return geom
    if not geom.is_valid:
        geom = make_valid(geom)
    return geom


def extract_polygons(geom: Any) -> list[Polygon]:
    geom = safe_valid(geom)
    if isinstance(geom, Polygon):
        return [geom] if not geom.is_empty else []
    if isinstance(geom, (MultiPolygon, GeometryCollection)):
        out: list[Polygon] = []
        for g in geom.geoms:
            out.extend(extract_polygons(g))
        return out
    return []


def extract_lines(geom: Any) -> list[LineString]:
    geom = safe_valid(geom)
    if isinstance(geom, LineString):
        return [geom] if not geom.is_empty else []
    if isinstance(geom, (MultiLineString, GeometryCollection)):
        out: list[LineString] = []
        for g in geom.geoms:
            out.extend(extract_lines(g))
        return out
    return []


def in_east_asia(geom: Any) -> bool:
    minx, miny, maxx, maxy = geom.bounds
    return maxx >= 70 and minx <= 145 and maxy >= 2 and miny <= 56


def build_graticules() -> list[dict[str, Any]]:
    features: list[dict[str, Any]] = []
    for lat in range(-60, 76, 15):
        kind = "graticule-major" if lat in (0, 30, -30, 60, -60) else "graticule"
        coords = [[lng, lat] for lng in range(-180, 181, 8)]
        features.append(
            {
                "type": "Feature",
                "properties": {"kind": kind},
                "geometry": {"type": "LineString", "coordinates": coords},
            }
        )
    for lng in range(-150, 181, 30):
        kind = "graticule-major" if lng in (0, 90, 120, -90) else "graticule"
        coords = [[lng, lat] for lat in range(-75, 81, 8)]
        features.append(
            {
                "type": "Feature",
                "properties": {"kind": kind},
                "geometry": {"type": "LineString", "coordinates": coords},
            }
        )
    return features


def main() -> None:
    raw = {name: load_cached_json(name, url) for name, url in SOURCES.items()}
    features: list[dict[str, Any]] = []

    # 1. Graticules
    features.extend(build_graticules())

    # 2. World landmasses (Natural Earth 50m land simplified)
    land_polys = []
    for feat in raw["ne_50m_land.geojson"]["features"]:
        for poly in extract_polygons(shape(feat["geometry"])):
            ea = in_east_asia(poly)
            area_thresh = 0.02 if ea else 0.12
            tol = 0.05 if ea else 0.16
            if poly.area < area_thresh:
                continue
            simp = safe_valid(poly.simplify(tol, preserve_topology=True))
            for clean_poly in extract_polygons(simp):
                if clean_poly.area >= area_thresh * 0.6:
                    land_polys.append((clean_poly, 3 if ea else 2))

    for poly, prec in land_polys:
        cleaned = clean_geometry(mapping(poly), precision=prec)
        if cleaned:
            features.append({"type": "Feature", "properties": {"kind": "land"}, "geometry": cleaned})

    # 3. High-relief mountain/plateau regions for 'relief' mode
    for feat in raw["ne_50m_regions.geojson"]["features"]:
        props = feat.get("properties") or {}
        cla = (props.get("FEATURECLA") or props.get("featurecla") or "").lower()
        name = props.get("NAME") or props.get("name") or ""
        if cla not in ("plateau", "range/mtn", "mountain", "highland", "basin"):
            continue
        geom = safe_valid(shape(feat["geometry"]).simplify(0.24, preserve_topology=True))
        for clean_poly in extract_polygons(geom):
            if clean_poly.area < 0.6:
                continue
            cleaned = clean_geometry(mapping(clean_poly), precision=2)
            if cleaned:
                features.append(
                    {
                        "type": "Feature",
                        "properties": {"kind": "relief", "name": name},
                        "geometry": cleaned,
                    }
                )

    # 4. China official mask + outer boundary + provinces (DataV GeoAtlas)
    cn_outer_polys: list[Polygon] = []
    for f in raw["cn_outer.json"]["features"]:
        cn_outer_polys.extend(extract_polygons(shape(f["geometry"])))
    buffered_cn_parts = [
        safe_valid(p.simplify(0.06, preserve_topology=True).buffer(0.45))
        for p in cn_outer_polys
        if p.area >= 0.005
    ]
    cn_mask = safe_valid(unary_union(buffered_cn_parts))

    for feat in raw["cn_full.json"]["features"]:
        props = feat.get("properties") or {}
        adcode = str(props.get("adcode") or "")
        name = str(props.get("name") or "")
        geom = safe_valid(shape(feat["geometry"]))
        if adcode == "100000_JD":
            # Ten-dash / South China Sea islands boundary lines
            simp = safe_valid(geom.simplify(0.05, preserve_topology=True))
            lines = extract_lines(simp.boundary if simp.geom_type in ("Polygon", "MultiPolygon", "GeometryCollection") else simp)
            for ln in lines:
                cleaned = clean_geometry(mapping(ln), precision=3)
                if cleaned:
                    features.append(
                        {
                            "type": "Feature",
                            "properties": {"kind": "china-outline", "name": "十段线"},
                            "geometry": cleaned,
                        }
                    )
            continue

        simp = safe_valid(geom.simplify(0.05, preserve_topology=True))
        for clean_poly in extract_polygons(simp):
            if clean_poly.area < 0.003:
                continue
            cleaned = clean_geometry(mapping(clean_poly), precision=3)
            if cleaned:
                features.append(
                    {
                        "type": "Feature",
                        "properties": {"kind": "province", "name": name},
                        "geometry": cleaned,
                    }
                )

    # Crisp outer China national border
    for poly in cn_outer_polys:
        simp = safe_valid(poly.simplify(0.045, preserve_topology=True))
        for clean_poly in extract_polygons(simp):
            if clean_poly.area < 0.003:
                continue
            cleaned = clean_geometry(mapping(clean_poly.boundary), precision=3)
            if cleaned:
                features.append(
                    {
                        "type": "Feature",
                        "properties": {"kind": "china-outline"},
                        "geometry": cleaned,
                    }
                )

    # 5. International borders OUTSIDE China mask (prevents border conflicts)
    for feat in raw["ne_110m_borders.geojson"]["features"]:
        geom = safe_valid(shape(feat["geometry"]))
        clipped = safe_valid(geom.difference(cn_mask))
        simp = safe_valid(clipped.simplify(0.08, preserve_topology=True))
        lines = extract_lines(simp)
        for ln in lines:
            cleaned = clean_geometry(mapping(ln), precision=3)
            if cleaned:
                features.append({"type": "Feature", "properties": {"kind": "border"}, "geometry": cleaned})

    # 6. Lakes
    for feat in raw["ne_50m_lakes.geojson"]["features"]:
        props = feat.get("properties") or {}
        rank = props.get("scalerank")
        if rank is None:
            rank = props.get("SCALERANK", 10)
        geom = shape(feat["geometry"])
        ea = in_east_asia(geom)
        max_rank = 6 if ea else 2
        if int(rank) > max_rank:
            continue
        tol = 0.03 if ea else 0.09
        simp = geom.simplify(tol, preserve_topology=True)
        if simp.is_empty or simp.area < 0.012:
            continue
        cleaned = clean_geometry(mapping(simp), precision=3 if ea else 2)
        if cleaned:
            features.append({"type": "Feature", "properties": {"kind": "lake"}, "geometry": cleaned})

    # 7. Rivers
    for feat in raw["ne_50m_rivers.geojson"]["features"]:
        props = feat.get("properties") or {}
        rank = props.get("scalerank")
        if rank is None:
            rank = props.get("SCALERANK", 10)
        geom = shape(feat["geometry"])
        ea = in_east_asia(geom)
        max_rank = 6 if ea else 3
        if int(rank) > max_rank:
            continue
        tol = 0.05 if ea else 0.12
        simp = geom.simplify(tol, preserve_topology=True)
        if simp.is_empty or simp.length < 0.5:
            continue
        cleaned = clean_geometry(mapping(simp), precision=3 if ea else 2)
        if cleaned:
            features.append({"type": "Feature", "properties": {"kind": "river"}, "geometry": cleaned})

    # 8. Geographic Reference Anchors
    for name, lng, lat, min_zoom, role in PLACE_ANCHORS:
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "kind": "place-anchor",
                    "name": name,
                    "minZoom": min_zoom,
                    "role": role,
                },
                "geometry": {"type": "Point", "coordinates": [round(lng, 3), round(lat, 3)]},
            }
        )

    out_collection = {"type": "FeatureCollection", "features": features}
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(out_collection, ensure_ascii=False, separators=(",", ":"))
    OUT_PATH.write_text(serialized, encoding="utf-8")
    print(f"Wrote {OUT_PATH} ({len(features)} features, {len(serialized.encode('utf-8')) / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
