#!/usr/bin/env python3
"""Build the frozen real COCO val2017 slice for the IoU metrics site.

Everything the site shows is produced from two real sources:
  1. official COCO val2017 instance annotations (instances_val2017.json),
  2. actual torchvision Faster R-CNN ResNet-50 FPN v2 raw outputs.

The slice is fixed: the first 500 val2017 images by ascending image_id, keeping
8 common classes. Nothing is picked because of its score.

Stages (default: all, reusing whatever is already cached on disk):

    python research/coco/build_real_slice.py                 # download + infer + build
    python research/coco/build_real_slice.py --stage download
    python research/coco/build_real_slice.py --stage infer --workers 16
    python research/coco/build_real_slice.py --stage build

Outputs:
    research/coco/images/<file_name>.jpg     500 raw val2017 images
    research/coco/predictions_raw.json       unaltered model output (all labels)
    research/coco/manifest.json              provenance: counts, hashes, active pick
    repo/assets/metrics-data.js              frozen browser/Node data artifact
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import queue
import sys
import threading
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

def find_repo_root() -> Path:
    """Locate the site repo above this script, wherever the script is copied."""
    here = Path(__file__).resolve().parent
    for candidate in (here.parent.parent, here.parent.parent.parent):
        if (candidate / "assets" / "metrics.js").exists():
            return candidate
        if (candidate / "repo" / "assets" / "metrics.js").exists():
            return candidate / "repo"
    raise SystemExit(f"cannot locate repo root (assets/metrics.js) above {here}")


def default_data_dir(here: Path) -> Path:
    """Prefer the directory this script sits in; fall back to a research/coco
    checkout next to the repo so the committed copy stays runnable."""
    if (here / "annotations" / "instances_val2017.json").exists():
        return here
    for candidate in (here.parent.parent.parent / "research" / "coco",
                      Path.cwd() / "research" / "coco"):
        if (candidate / "annotations" / "instances_val2017.json").exists():
            return candidate.resolve()
    return here


HERE = Path(__file__).resolve().parent
DATA_DIR = default_data_dir(HERE)  # --data-dir can point at a checkout that keeps raw downloads elsewhere
REPO = find_repo_root()
ANN_PATH = DATA_DIR / "annotations" / "instances_val2017.json"
IMAGE_DIR = DATA_DIR / "images"
RAW_PRED_PATH = DATA_DIR / "predictions_raw.json"
MANIFEST_PATH = DATA_DIR / "manifest.json"
ARTIFACT_PATH = REPO / "assets" / "metrics-data.js"
ACTIVE_PHOTO_PATH = REPO / "assets" / "active-photo.jpg"

GEN_DATE = "2026-12-23"
SOURCE_URL = "https://cocodataset.org/#download"
ANNOTATION_URL = "http://images.cocodataset.org/annotations/annotations_trainval2017.zip"
IMAGE_URL = "http://images.cocodataset.org/val2017/{file_name}"

# Display order is part of the contract; keep it stable.
CLASSES = [
    {"key": "person", "label": "人", "en": "person", "short": "人", "cocoId": 1},
    {"key": "car", "label": "汽车", "en": "car", "short": "车", "cocoId": 3},
    {"key": "chair", "label": "椅子", "en": "chair", "short": "椅", "cocoId": 62},
    {"key": "bottle", "label": "瓶子", "en": "bottle", "short": "瓶", "cocoId": 44},
    {"key": "book", "label": "书", "en": "book", "short": "书", "cocoId": 84},
    {"key": "cup", "label": "杯子", "en": "cup", "short": "杯", "cocoId": 47},
    {"key": "dining_table", "label": "餐桌", "en": "dining table", "short": "桌", "cocoId": 67},
    {"key": "bowl", "label": "碗", "en": "bowl", "short": "碗", "cocoId": 51},
]
BY_COCO_ID = {c["cocoId"]: c for c in CLASSES}
MODEL_NAME = "Faster R-CNN ResNet-50 FPN v2 (torchvision)"
WEIGHTS_NAME = "FasterRCNN_ResNet50_FPN_V2_Weights.DEFAULT"
SLICE_N = 500


def sha256_file(path: Path, chunk: int = 1 << 20) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            block = fh.read(chunk)
            if not block:
                break
            h.update(block)
    return h.hexdigest()


def load_annotations() -> dict:
    if not ANN_PATH.exists():
        raise SystemExit(f"missing annotations: {ANN_PATH}")
    with ANN_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def build_slice(ann: dict) -> list[dict]:
    images = sorted(ann["images"], key=lambda im: im["id"])[:SLICE_N]
    if len(images) != SLICE_N:
        raise SystemExit(f"annotation file only has {len(images)} images")
    return images


# --------------------------------------------------------------------------
# stage 1: download
# --------------------------------------------------------------------------

def download_images(images: list[dict], workers: int = 16) -> dict:
    import requests
    from PIL import Image

    IMAGE_DIR.mkdir(parents=True, exist_ok=True)

    def fetch(meta: dict) -> tuple[dict, str, int]:
        path = IMAGE_DIR / meta["file_name"]
        expected = (meta["width"], meta["height"])
        if path.exists() and path.stat().st_size > 0:
            try:
                with Image.open(path) as im:
                    if im.size == expected:
                        return meta, "cached", path.stat().st_size
            except Exception:
                pass
        url = IMAGE_URL.format(file_name=meta["file_name"])
        last_error = None
        for attempt in range(4):
            try:
                resp = requests.get(url, timeout=(10, 60))
                resp.raise_for_status()
                if not resp.content:
                    raise ValueError("empty body")
                tmp = path.with_suffix(path.suffix + ".part")
                tmp.write_bytes(resp.content)
                with Image.open(tmp) as im:
                    im.verify()
                with Image.open(tmp) as im:
                    if im.size != expected:
                        raise ValueError(f"size {im.size} != annotation {expected}")
                    im.convert("RGB").load()
                os.replace(tmp, path)
                return meta, "downloaded", path.stat().st_size
            except Exception as exc:  # network / decode
                last_error = exc
                time.sleep(0.6 * (attempt + 1))
        raise RuntimeError(f"{meta['file_name']}: {last_error}")

    started = time.time()
    done = 0
    rows = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(fetch, meta) for meta in images]
        for fut in futures:
            meta, status, size = fut.result()
            rows.append({
                "id": meta["id"],
                "fileName": meta["file_name"],
                "width": meta["width"],
                "height": meta["height"],
                "bytes": size,
            })
            done += 1
            if done % 50 == 0 or done == len(images):
                elapsed = time.time() - started
                print(f"  download {done}/{len(images)}  {elapsed:.1f}s", flush=True)

    rows.sort(key=lambda r: r["id"])
    total_bytes = sum(r["bytes"] for r in rows)
    print(f"  images on disk: {len(rows)}, total {total_bytes / 1e6:.1f} MB", flush=True)
    return {"rows": rows, "totalBytes": total_bytes}


# --------------------------------------------------------------------------
# stage 2: inference
# --------------------------------------------------------------------------

def run_inference(images: list[dict], workers: int = 12) -> dict:
    import torch
    import torchvision
    from PIL import Image
    from torchvision.models.detection import (
        FasterRCNN_ResNet50_FPN_V2_Weights,
        fasterrcnn_resnet50_fpn_v2,
    )

    weights = FasterRCNN_ResNet50_FPN_V2_Weights.DEFAULT
    model = fasterrcnn_resnet50_fpn_v2(weights=weights).eval()
    transform = weights.transforms()
    torch.set_num_threads(max(1, min(14, os.cpu_count() or 4)))

    def load(meta: dict):
        with Image.open(IMAGE_DIR / meta["file_name"]) as im:
            return im.convert("RGB")

    # Producer threads only decode JPEGs; model calls stay sequential on the
    # main thread so no detection result can interleave or differ per run.
    jobs: queue.Queue = queue.Queue(maxsize=max(4, workers * 2))
    loaded: queue.Queue = queue.Queue(maxsize=max(4, workers * 2))

    def producer() -> None:
        for meta in images:
            jobs.put(meta)
        for _ in range(workers):
            jobs.put(None)

    def loader() -> None:
        while True:
            meta = jobs.get()
            if meta is None:
                return
            try:
                loaded.put((meta, load(meta), None))
            except Exception as exc:  # surfaced on the main thread
                loaded.put((meta, None, exc))

    threads = [threading.Thread(target=producer, daemon=True)]
    threads += [threading.Thread(target=loader, daemon=True) for _ in range(workers)]
    for th in threads:
        th.start()

    started = time.time()
    results = {}
    for idx in range(1, len(images) + 1):
        meta, pil, error = loaded.get()
        if error is not None:
            raise RuntimeError(f"{meta['file_name']}: {error}")
        tensor = transform(pil)
        with torch.inference_mode():
            out = model([tensor])[0]
        results[str(meta["id"])] = {
            "fileName": meta["file_name"],
            "width": meta["width"],
            "height": meta["height"],
            "boxes": [[round(float(v), 2) for v in box] for box in out["boxes"].tolist()],
            "scores": [float(s) for s in out["scores"].tolist()],
            "labels": [int(l) for l in out["labels"].tolist()],
        }
        if idx % 10 == 0 or idx == len(images):
            elapsed = time.time() - started
            eta = elapsed / idx * (len(images) - idx)
            print(
                f"  infer {idx}/{len(images)}  {elapsed / 60:.1f} min elapsed, "
                f"~{eta / 60:.1f} min left",
                flush=True,
            )

    payload = {
        "model": MODEL_NAME,
        "weights": WEIGHTS_NAME,
        "torch": torch.__version__,
        "torchvision": torchvision.__version__,
        "generatedAt": GEN_DATE,
        "images": len(results),
        "detectionsPerImage": 100,
        "note": "unaltered outputs[0] for every slice image; label ids are torchvision/COCO category ids",
        "results": results,
    }
    RAW_PRED_PATH.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    print(f"  wrote {RAW_PRED_PATH} ({RAW_PRED_PATH.stat().st_size / 1e6:.1f} MB)", flush=True)
    return payload


# --------------------------------------------------------------------------
# stage 3: build the artifact
# --------------------------------------------------------------------------

def box_iou(a, b) -> float:
    ax2, ay2 = a[0] + a[2], a[1] + a[3]
    bx2, by2 = b[0] + b[2], b[1] + b[3]
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    union = a[2] * a[3] + b[2] * b[3] - inter
    return inter / union if union > 0 else 0.0


def pick_active(preds: list[dict], gt_by_class: dict, images: list[dict],
                forced_id: int | None = None) -> dict:
    """Pick one real detection whose best GT match has IoU 0.55-0.75.

    The pick is a teaching case, not a metric cherry-pick: it never changes any
    stored score. Preferences keep the box readable on screen: a person or car,
    a landscape 4:3 photo, a mid-sized object, a clean 0.58-0.72 overlap.
    """
    meta = {im["id"]: im for im in images}
    by_image_class = defaultdict(list)
    for cls_key, rows in gt_by_class.items():
        for row in rows:
            by_image_class[(row["imageId"], cls_key)].append(row)

    candidates = []
    for pred in preds:
        if pred["cls"] not in ("person", "car"):
            continue
        img = meta[pred["imageId"]]
        gt_rows = by_image_class.get((pred["imageId"], pred["cls"]), [])
        if not gt_rows:
            continue
        best = max(gt_rows, key=lambda g: box_iou((pred["x"], pred["y"], pred["w"], pred["h"]),
                                                  (g["x"], g["y"], g["w"], g["h"])))
        iou = box_iou((pred["x"], pred["y"], pred["w"], pred["h"]),
                      (best["x"], best["y"], best["w"], best["h"]))
        if not (0.55 <= iou <= 0.75):
            continue
        if pred["score"] < 65.0:  # default confidence gate: the case must be adopted
            continue
        gt_area_frac = (best["w"] * best["h"]) / (img["width"] * img["height"])
        if gt_area_frac < 0.02 or gt_area_frac > 0.40:
            continue
        if abs(img["width"] / img["height"] - 4 / 3) > 0.06:
            continue
        if min(best["w"], best["h"]) < 40:
            continue
        # cleanliness: few same-class GT in the photo, box not glued to an edge
        clutter = len(gt_rows)
        cx = (best["x"] + best["w"] / 2) / img["width"]
        cy = (best["y"] + best["h"] / 2) / img["height"]
        center_bonus = math.hypot(cx - 0.5, cy - 0.5)
        score = (
            (1.0 - abs(iou - 0.66) / 0.11) * 3.0
            + min(gt_area_frac, 0.20) * 8.0
            + (1.0 if clutter <= 1 else 1.0 / clutter)
            - center_bonus * 0.6
            + pred["score"] / 100.0
        )
        candidates.append((score, pred, best, iou, gt_area_frac, clutter))

    candidates.sort(key=lambda row: row[0], reverse=True)
    auto_top = candidates[0] if candidates else None
    if auto_top is not None:
        print(
            "  active candidate: image {imageId} {cls} IoU {iou:.4f} gtArea {area:.3f} "
            "clutter {clutter} score {score}".format(
                imageId=auto_top[1]["imageId"], cls=auto_top[1]["cls"], iou=auto_top[3],
                area=auto_top[4], clutter=auto_top[5], score=auto_top[1]["score"],
            ),
            flush=True,
        )

    if forced_id is not None:
        chosen = next((p for p in preds if p["id"] == forced_id), None)
        if chosen is None:
            raise SystemExit(f"--active-pred-id {forced_id} not found")
        gt_rows = by_image_class.get((chosen["imageId"], chosen["cls"]), [])
        if not gt_rows:
            raise SystemExit(f"--active-pred-id {forced_id} has no {chosen['cls']} GT")
        best = max(gt_rows, key=lambda g: box_iou(
            (chosen["x"], chosen["y"], chosen["w"], chosen["h"]), (g["x"], g["y"], g["w"], g["h"])))
        iou = box_iou((chosen["x"], chosen["y"], chosen["w"], chosen["h"]),
                      (best["x"], best["y"], best["w"], best["h"]))
        if not (0.55 <= iou <= 0.75):
            raise SystemExit(f"--active-pred-id {forced_id} best IoU {iou:.4f} outside 0.55-0.75")
        area_frac = (best["w"] * best["h"]) / (
            meta[chosen["imageId"]]["width"] * meta[chosen["imageId"]]["height"])
        if area_frac < 0.02 or area_frac > 0.40:
            raise SystemExit(f"--active-pred-id {forced_id} GT area {area_frac:.3f} outside 2-40%")
        print(f"  active forced: pred {forced_id} IoU {iou:.4f} gtArea {area_frac:.3f}", flush=True)
        return {
            "pred": chosen,
            "gt": best,
            "iou": iou,
            "candidates": len(candidates),
            "autoPredId": auto_top[1]["id"] if auto_top else None,
        }

    if auto_top is None:
        raise SystemExit("no active candidate with IoU in 0.55-0.75")
    top = auto_top
    return {
        "pred": top[1],
        "gt": top[2],
        "iou": top[3],
        "candidates": len(candidates),
        "autoPredId": top[1]["id"],
    }


def canvas_view(width: int, height: int) -> dict:
    scale = 100.0 / (width if width >= height else height)
    return {
        "scale": round(scale, 10),
        "offsetX": round((100.0 - width * scale) / 2.0, 4),
        "offsetY": round((100.0 - height * scale) / 2.0, 4),
    }


def to_canvas(box: dict, view: dict) -> dict:
    return {
        "x": round(view["offsetX"] + box["x"] * view["scale"], 2),
        "y": round(view["offsetY"] + box["y"] * view["scale"], 2),
        "w": round(box["w"] * view["scale"], 2),
        "h": round(box["h"] * view["scale"], 2),
    }


def build_artifact(ann: dict, images: list[dict], raw: dict,
                   forced_active_id: int | None = None) -> dict:
    from PIL import Image

    image_meta = {im["id"]: im for im in images}
    image_ids = set(image_meta)

    # --- GT: iscrowd=0 only, original pixel bbox, deterministic order
    gt_by_class = {c["key"]: [] for c in CLASSES}
    skipped_crowd = 0
    gt_seq = 0
    for a in ann["annotations"]:
        if a["image_id"] not in image_ids:
            continue
        cls = BY_COCO_ID.get(a["category_id"])
        if cls is None:
            continue
        if a["iscrowd"] != 0:
            skipped_crowd += 1
            continue
        x, y, w, h = (float(v) for v in a["bbox"])
        if w <= 0 or h <= 0:
            continue
        gt_seq += 1
        gt_by_class[cls["key"]].append({
            "id": gt_seq,
            "imageId": a["image_id"],
            "x": round(x, 2),
            "y": round(y, 2),
            "w": round(w, 2),
            "h": round(h, 2),
        })
    for rows in gt_by_class.values():
        rows.sort(key=lambda r: (r["imageId"], r["id"]))
    gt_count = sum(len(rows) for rows in gt_by_class.values())

    # --- predictions: chosen labels only, scores/boxes untouched apart from
    #     the documented display rounding (1 decimal pixel, 2 decimals of %).
    preds = []
    pred_seq = 0
    dropped_zero = 0
    for image_id in sorted(image_ids):
        res = raw["results"][str(image_id)]
        width, height = res["width"], res["height"]
        for box, score, label in zip(res["boxes"], res["scores"], res["labels"]):
            cls = BY_COCO_ID.get(label)
            if cls is None:
                continue
            x1 = min(max(0.0, box[0]), width)
            y1 = min(max(0.0, box[1]), height)
            x2 = min(max(0.0, box[2]), width)
            y2 = min(max(0.0, box[3]), height)
            if x2 - x1 < 0.05 or y2 - y1 < 0.05:
                dropped_zero += 1
                continue
            # Display rounding only: keep the box inside the original pixels.
            bx = min(round(x1, 1), round(width - 0.1, 1))
            by = min(round(y1, 1), round(height - 0.1, 1))
            bw = min(max(0.1, round(x2 - x1, 1)), round(width - bx, 1))
            bh = min(max(0.1, round(y2 - y1, 1)), round(height - by, 1))
            pred_seq += 1
            preds.append({
                "id": pred_seq,
                "cls": cls["key"],
                "score": round(score * 100.0, 2),
                "imageId": image_id,
                "x": bx,
                "y": by,
                "w": bw,
                "h": bh,
            })
    pred_count = len(preds)
    per_class_pred = Counter(p["cls"] for p in preds)

    active = pick_active(preds, gt_by_class, images, forced_active_id)
    pred = active["pred"]
    gt = active["gt"]
    image = image_meta[pred["imageId"]]
    view = canvas_view(image["width"], image["height"])

    same_class_gt = [row for row in gt_by_class[pred["cls"]] if row["imageId"] == image["id"]]
    gt_candidates = []
    for row in same_class_gt:
        item = {"id": row["id"]}
        item.update(to_canvas(row, view))
        gt_candidates.append(item)
    gt_candidates.sort(key=lambda r: r["id"])

    # pixel-coordinate IoU, re-derived from the frozen values
    frozen_iou = box_iou(
        (pred["x"], pred["y"], pred["w"], pred["h"]),
        (gt["x"], gt["y"], gt["w"], gt["h"]),
    )
    canvas_pred = to_canvas(pred, view)
    canvas_gt = to_canvas(gt, view)
    canvas_iou = box_iou(
        (canvas_pred["x"], canvas_pred["y"], canvas_pred["w"], canvas_pred["h"]),
        (canvas_gt["x"], canvas_gt["y"], canvas_gt["w"], canvas_gt["h"]),
    )

    active_pred = None
    for p in preds:
        if p["id"] == pred["id"]:
            active_pred = p
            break
    active_pred["active"] = True

    # A small real photo for the site's context caption; the crop is only a
    # convenience asset, never a data source.
    try:
        with Image.open(IMAGE_DIR / image["file_name"]) as im:
            thumb = im.convert("RGB")
            target_w = 480
            if thumb.width > target_w:
                thumb = thumb.resize((target_w, round(thumb.height * target_w / thumb.width)),
                                     Image.LANCZOS)
            thumb.save(ACTIVE_PHOTO_PATH, "JPEG", quality=82, optimize=True)
        photo_rel = "assets/active-photo.jpg"
        photo_bytes = ACTIVE_PHOTO_PATH.stat().st_size
    except Exception as exc:  # asset is optional, data still builds
        print(f"  warning: could not write active photo: {exc}", flush=True)
        photo_rel, photo_bytes = None, None

    ann_sha = sha256_file(ANN_PATH)
    weights_cache = Path.home() / ".cache" / "torch" / "hub" / "checkpoints" / (
        "fasterrcnn_resnet50_fpn_v2_coco-dd69338a.pth"
    )
    weights_sha = sha256_file(weights_cache) if weights_cache.exists() else None

    dataset = {
        "name": "COCO val2017 (fixed slice)",
        "title": "COCO val2017 · 真实检测切片",
        "sourceUrl": SOURCE_URL,
        "annotationUrl": ANNOTATION_URL,
        "annotationFile": "instances_val2017.json",
        "annotationSha256": ann_sha,
        "fullImages": len(ann["images"]),
        "fullAnnotations": len(ann["annotations"]),
        "fullClasses": len(ann["categories"]),
        "imageCount": len(images),
        "gtCount": gt_count,
        "predictionCount": pred_count,
        "classCount": len(CLASSES),
        "model": MODEL_NAME,
        "weights": WEIGHTS_NAME,
        "weightsSha256": weights_sha,
        "sliceRule": "COCO val2017 · image_id 升序前 500 张 · 8 个常见类别",
        "generatedAt": GEN_DATE,
        "license": "CC BY 4.0 (COCO annotations); images © their Flickr authors, see flickrUrl",
    }

    artifact = {
        "dataset": dataset,
        "classes": [
            {"key": c["key"], "label": c["label"], "en": c["en"], "short": c["short"]}
            for c in CLASSES
        ],
        "gtByClass": gt_by_class,
        "predictions": preds,
        "activeId": active_pred["id"],
        "activeGtId": gt["id"],
        "activePredId": pred["id"],
        "activeClass": pred["cls"],
        "activeView": view,
        "activeGt": canvas_gt,
        "activePred": canvas_pred,
        "activePredRaw": {
            "x": pred["x"], "y": pred["y"], "w": pred["w"], "h": pred["h"],
            "score": round(pred["score"] / 100.0, 6),
        },
        "activeGtRaw": {"x": gt["x"], "y": gt["y"], "w": gt["w"], "h": gt["h"]},
        "activeImage": {
            "id": image["id"],
            "fileName": image["file_name"],
            "width": image["width"],
            "height": image["height"],
            "cocoUrl": image["coco_url"],
            "flickrUrl": image["flickr_url"],
            "license": image.get("license"),
            "photo": photo_rel,
            "photoBytes": photo_bytes,
            "gtCandidates": gt_candidates,
        },
    }

    stats = {
        "gtByClass": {k: len(v) for k, v in gt_by_class.items()},
        "predByClass": {c["key"]: per_class_pred.get(c["key"], 0) for c in CLASSES},
        "gtCount": gt_count,
        "predictionCount": pred_count,
        "skippedCrowd": skipped_crowd,
        "droppedZeroArea": dropped_zero,
        "annotationSha256": ann_sha,
        "weightsSha256": weights_sha,
        "active": {
            "iouPixels": round(frozen_iou, 4),
            "iouCanvas": round(canvas_iou, 4),
            "candidates": active["candidates"],
            "autoPickId": active.get("autoPredId"),
            "class": pred["cls"],
            "predId": pred["id"],
            "gtId": gt["id"],
            "imageId": image["id"],
            "fileName": image["file_name"],
            "score100": pred["score"],
            "gtAreaFrac": round((gt["w"] * gt["h"]) / (image["width"] * image["height"]), 4),
        },
    }
    return artifact, stats


# --------------------------------------------------------------------------
# writers
# --------------------------------------------------------------------------

def _indent_json(value, pad: int = 2) -> str:
    """json.dumps with every continuation line shifted by ``pad`` spaces."""
    text = json.dumps(value, ensure_ascii=False, indent=2)
    return text.replace("\n", "\n" + " " * pad)


def write_artifact(artifact: dict, path: Path) -> None:
    lines = [
        "// Generated by research/coco/build_real_slice.py — do not edit by hand.",
        "// Source: COCO val2017 annotations + torchvision Faster R-CNN ResNet-50 FPN v2.",
        "(function (root) {",
        "  var D = {",
        '    "dataset": ' + _indent_json(artifact["dataset"], 4) + ",",
        '    "classes": ' + _indent_json(artifact["classes"], 4) + ",",
        '    "gtByClass": {',
    ]
    for cls in artifact["classes"]:
        key = cls["key"]
        rows = artifact["gtByClass"][key]
        lines.append(f'      "{key}": [')
        for row in rows:
            lines.append("        " + json.dumps(row, ensure_ascii=False, separators=(",", ":")) + ",")
        lines.append("      ],")
    lines.append("    },")
    lines.append('    "predictions": [')
    for pred in artifact["predictions"]:
        lines.append("      " + json.dumps(pred, ensure_ascii=False, separators=(",", ":")) + ",")
    lines.append("    ],")
    tail_keys = (
        "activeId", "activeGtId", "activePredId", "activeClass", "activeView",
        "activeGt", "activePred", "activePredRaw", "activeGtRaw", "activeImage",
    )
    for index, key in enumerate(tail_keys):
        comma = "," if index < len(tail_keys) - 1 else ""
        lines.append(f'    "{key}": ' + _indent_json(artifact[key], 4) + comma)
    lines.extend([
        "  };",
        "  root.CVMetricsData = D;",
        "  if (typeof module !== 'undefined' && module.exports) module.exports = D;",
        "})(typeof window !== 'undefined' ? window : globalThis);",
    ])
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def write_manifest(ann: dict, images: list[dict], download: dict, stats: dict,
                   artifact: dict) -> None:
    manifest = {
        "dataset": artifact["dataset"],
        "slice": {
            "rule": "COCO val2017 images sorted by image_id ascending, first 500",
            "imageIds": {"first": images[0]["id"], "last": images[-1]["id"]},
            "imageCount": len(images),
            "classes": [
                {"key": c["key"], "en": c["en"], "cocoCategoryId": c["cocoId"]}
                for c in CLASSES
            ],
            "gtRule": "iscrowd == 0 only; bbox kept as original [x,y,w,h] pixels",
        },
        "counts": {
            "fullImages": len(ann["images"]),
            "fullAnnotations": len(ann["annotations"]),
            "fullClasses": len(ann["categories"]),
            "sliceImages": len(images),
            "sliceGt": stats["gtCount"],
            "slicePredictions": stats["predictionCount"],
            "gtByClass": stats["gtByClass"],
            "predByClass": stats["predByClass"],
            "crowdAnnotationsSkipped": stats["skippedCrowd"],
        },
        "sources": {
            "annotationUrl": ANNOTATION_URL,
            "annotationSha256": stats["annotationSha256"],
            "imageUrlTemplate": IMAGE_URL,
            "downloadedAt": GEN_DATE,
            "datasetPage": SOURCE_URL,
        },
        "images": {
            "count": len(download["rows"]),
            "totalBytes": download["totalBytes"],
            "directory": "research/coco/images/ (gitignored; regenerate with --stage download)",
            "files": download["rows"],
        },
        "note": "Raw COCO images, annotations and predictions_raw.json are NOT committed; "
                "the builder, this manifest and assets/metrics-data.js are.",
        "builder": {
            "path": "research/coco/build_real_slice.py",
            "rerun": "python research/coco/build_real_slice.py  # download + infer + build",
        },
        "artifact": {
            "path": "assets/metrics-data.js",
            "bytes": None,
            "sha256": None,
        },
        "model": {
            "name": MODEL_NAME,
            "weights": WEIGHTS_NAME,
            "weightsSha256": stats["weightsSha256"],
            "torch": raw_version("torch"),
            "torchvision": raw_version("torchvision"),
            "transform": "FasterRCNN_ResNet50_FPN_V2_Weights.DEFAULT.transforms()",
            "inference": "model([tensor]) under torch.inference_mode(), one image at a time",
            "postprocessing": "torchvision defaults (score_thresh 0.05, NMS 0.5, 100 dets/image)",
            "frozenPredictions": "predictionCount in dataset; scores x100 rounded to 2 dp, "
                                 "boxes rounded to 1 px; no score or box is altered otherwise",
        },
        "active": stats["active"],
        "generatedAt": GEN_DATE,
    }
    if ARTIFACT_PATH.exists():
        manifest["artifact"]["bytes"] = ARTIFACT_PATH.stat().st_size
        manifest["artifact"]["sha256"] = sha256_file(ARTIFACT_PATH)
    MANIFEST_PATH.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"  wrote {MANIFEST_PATH} ({MANIFEST_PATH.stat().st_size / 1e3:.1f} KB)", flush=True)


_versions: dict = {}


def raw_version(name: str) -> str:
    return _versions.get(name, "")


# --------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stage", choices=["download", "infer", "build", "all"], default="all")
    ap.add_argument("--workers", type=int, default=16, help="download/loader threads")
    ap.add_argument("--data-dir", type=Path, default=None,
                    help="where annotations/, images/ and predictions_raw.json live (default: next to this script)")
    ap.add_argument("--active-pred-id", type=int, default=None,
                    help="override the auto-picked active detection id (must still have GT IoU 0.55-0.75)")
    args = ap.parse_args()

    if args.data_dir is not None:
        global DATA_DIR, ANN_PATH, IMAGE_DIR, RAW_PRED_PATH, MANIFEST_PATH
        DATA_DIR = args.data_dir.resolve()
        ANN_PATH = DATA_DIR / "annotations" / "instances_val2017.json"
        IMAGE_DIR = DATA_DIR / "images"
        RAW_PRED_PATH = DATA_DIR / "predictions_raw.json"
        MANIFEST_PATH = DATA_DIR / "manifest.json"
    print(f"data dir: {DATA_DIR}", flush=True)

    ann = load_annotations()
    images = build_slice(ann)
    print(f"slice: {len(images)} images, image_id {images[0]['id']}..{images[-1]['id']}", flush=True)

    download = None
    raw = None
    if args.stage in ("download", "all"):
        download = download_images(images, workers=args.workers)
    if args.stage == "download":
        return 0
    if args.stage in ("infer", "all"):
        if RAW_PRED_PATH.exists():
            raw = json.loads(RAW_PRED_PATH.read_text(encoding="utf-8"))
            if raw.get("images") != len(images):
                raise SystemExit("cached predictions do not cover the slice; delete and rerun")
            print(f"reusing {RAW_PRED_PATH}", flush=True)
        else:
            raw = run_inference(images, workers=min(args.workers, 16))
    if args.stage == "infer":
        return 0
    if args.stage == "build":
        if not RAW_PRED_PATH.exists():
            raise SystemExit("no predictions_raw.json; run --stage infer first")
        raw = json.loads(RAW_PRED_PATH.read_text(encoding="utf-8"))
    if args.stage in ("download", "build", "all") and download is None:
        download = {"rows": [], "totalBytes": 0}
        for meta in images:
            path = IMAGE_DIR / meta["file_name"]
            if not path.exists():
                raise SystemExit(f"missing image {path}; run --stage download first")
            download["rows"].append({
                "id": meta["id"], "fileName": meta["file_name"],
                "width": meta["width"], "height": meta["height"],
                "bytes": path.stat().st_size,
            })
        download["totalBytes"] = sum(r["bytes"] for r in download["rows"])

    import torch
    import torchvision

    _versions.update({"torch": torch.__version__, "torchvision": torchvision.__version__})
    artifact, stats = build_artifact(ann, images, raw, args.active_pred_id)
    write_artifact(artifact, ARTIFACT_PATH)
    write_manifest(ann, images, download, stats, artifact)
    print(json.dumps({"gtCount": stats["gtCount"], "predictionCount": stats["predictionCount"],
                      "artifactBytes": ARTIFACT_PATH.stat().st_size,
                      "active": stats["active"]}, ensure_ascii=False, indent=2), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
