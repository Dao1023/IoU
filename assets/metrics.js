/* =========================================================================
   指标推导台 — pure metric derivation engine
   No DOM access. Works in the browser (window.CVMetrics) and in Node
   (require('./assets/metrics.js')).

   One state, one chain: evaluate({pred, tau, conf}) derives the overlap
   ledger, the per-class TP/FP/FN working point, the all-point interpolated
   PR curve, AP and mAP from the same (gt, pred, tau, conf) inputs.

   Coordinate system: 0–100 on both axes.
   ========================================================================= */
(function (root) {
  'use strict';

  /* Four classes, in scoreboard order. */
  var CLASSES = [
    { key: 'cat', label: '猫', en: 'cat', short: '猫' },
    { key: 'dog', label: '狗', en: 'dog', short: '狗' },
    { key: 'car', label: '汽车', en: 'car', short: '车' },
    { key: 'person', label: '行人', en: 'person', short: '人' }
  ];

  var GT_DEFAULT = { x: 20, y: 20, w: 40, h: 40 };
  var PRED_DEFAULT = { x: 24, y: 28, w: 40, h: 40 };

  var GT_PER_CLASS = 30;
  var GT_COUNT = 120;

  /* 192 predictions = 4 classes x 48, frozen from a seeded build (seed 64).
     Rule: per-class Python random.Random(64*1000 + classIndex*97 + 17)
     sampled 48 distinct scores from 15..99, then drew a hit with probability
     base + .15*((score-50)/50) (bases .62/.50/.58/.36) and an IoU: hit
     .50-.93, miss .15-.49. The sole active row (id 3, cat, score 84) carries
     iou:null — its IoU is measured live from the draggable box. This is a
     frozen constant, never generated at runtime; rules are in README.md. */
  var PREDICTIONS = [
    { id: 1, cls: 'cat', score: 99, iou: 0.776 },
    { id: 2, cls: 'cat', score: 95, iou: 0.418 },
    { id: 3, cls: 'cat', score: 84, iou: null, active: true },
    { id: 4, cls: 'cat', score: 93, iou: 0.798 },
    { id: 5, cls: 'cat', score: 91, iou: 0.906 },
    { id: 6, cls: 'cat', score: 90, iou: 0.71 },
    { id: 7, cls: 'cat', score: 89, iou: 0.713 },
    { id: 8, cls: 'cat', score: 87, iou: 0.537 },
    { id: 9, cls: 'cat', score: 82, iou: 0.786 },
    { id: 10, cls: 'cat', score: 81, iou: 0.928 },
    { id: 11, cls: 'cat', score: 80, iou: 0.673 },
    { id: 12, cls: 'cat', score: 79, iou: 0.906 },
    { id: 13, cls: 'cat', score: 77, iou: 0.411 },
    { id: 14, cls: 'cat', score: 76, iou: 0.405 },
    { id: 15, cls: 'cat', score: 75, iou: 0.531 },
    { id: 16, cls: 'cat', score: 74, iou: 0.907 },
    { id: 17, cls: 'cat', score: 73, iou: 0.563 },
    { id: 18, cls: 'cat', score: 72, iou: 0.472 },
    { id: 19, cls: 'cat', score: 71, iou: 0.542 },
    { id: 20, cls: 'cat', score: 68, iou: 0.328 },
    { id: 21, cls: 'cat', score: 61, iou: 0.548 },
    { id: 22, cls: 'cat', score: 60, iou: 0.165 },
    { id: 23, cls: 'cat', score: 57, iou: 0.877 },
    { id: 24, cls: 'cat', score: 56, iou: 0.64 },
    { id: 25, cls: 'cat', score: 54, iou: 0.272 },
    { id: 26, cls: 'cat', score: 49, iou: 0.25 },
    { id: 27, cls: 'cat', score: 48, iou: 0.39 },
    { id: 28, cls: 'cat', score: 47, iou: 0.783 },
    { id: 29, cls: 'cat', score: 46, iou: 0.262 },
    { id: 30, cls: 'cat', score: 44, iou: 0.832 },
    { id: 31, cls: 'cat', score: 40, iou: 0.827 },
    { id: 32, cls: 'cat', score: 39, iou: 0.789 },
    { id: 33, cls: 'cat', score: 37, iou: 0.285 },
    { id: 34, cls: 'cat', score: 36, iou: 0.225 },
    { id: 35, cls: 'cat', score: 35, iou: 0.627 },
    { id: 36, cls: 'cat', score: 34, iou: 0.253 },
    { id: 37, cls: 'cat', score: 32, iou: 0.9 },
    { id: 38, cls: 'cat', score: 31, iou: 0.526 },
    { id: 39, cls: 'cat', score: 30, iou: 0.847 },
    { id: 40, cls: 'cat', score: 29, iou: 0.921 },
    { id: 41, cls: 'cat', score: 26, iou: 0.317 },
    { id: 42, cls: 'cat', score: 25, iou: 0.67 },
    { id: 43, cls: 'cat', score: 24, iou: 0.375 },
    { id: 44, cls: 'cat', score: 22, iou: 0.767 },
    { id: 45, cls: 'cat', score: 20, iou: 0.905 },
    { id: 46, cls: 'cat', score: 18, iou: 0.165 },
    { id: 47, cls: 'cat', score: 17, iou: 0.866 },
    { id: 48, cls: 'cat', score: 16, iou: 0.623 },
    { id: 49, cls: 'dog', score: 99, iou: 0.616 },
    { id: 50, cls: 'dog', score: 97, iou: 0.733 },
    { id: 51, cls: 'dog', score: 96, iou: 0.375 },
    { id: 52, cls: 'dog', score: 94, iou: 0.296 },
    { id: 53, cls: 'dog', score: 93, iou: 0.539 },
    { id: 54, cls: 'dog', score: 91, iou: 0.228 },
    { id: 55, cls: 'dog', score: 90, iou: 0.366 },
    { id: 56, cls: 'dog', score: 89, iou: 0.745 },
    { id: 57, cls: 'dog', score: 88, iou: 0.813 },
    { id: 58, cls: 'dog', score: 87, iou: 0.741 },
    { id: 59, cls: 'dog', score: 86, iou: 0.621 },
    { id: 60, cls: 'dog', score: 85, iou: 0.552 },
    { id: 61, cls: 'dog', score: 84, iou: 0.256 },
    { id: 62, cls: 'dog', score: 80, iou: 0.647 },
    { id: 63, cls: 'dog', score: 76, iou: 0.285 },
    { id: 64, cls: 'dog', score: 75, iou: 0.244 },
    { id: 65, cls: 'dog', score: 74, iou: 0.159 },
    { id: 66, cls: 'dog', score: 72, iou: 0.512 },
    { id: 67, cls: 'dog', score: 71, iou: 0.34 },
    { id: 68, cls: 'dog', score: 70, iou: 0.453 },
    { id: 69, cls: 'dog', score: 66, iou: 0.927 },
    { id: 70, cls: 'dog', score: 64, iou: 0.898 },
    { id: 71, cls: 'dog', score: 62, iou: 0.482 },
    { id: 72, cls: 'dog', score: 61, iou: 0.419 },
    { id: 73, cls: 'dog', score: 60, iou: 0.599 },
    { id: 74, cls: 'dog', score: 59, iou: 0.791 },
    { id: 75, cls: 'dog', score: 57, iou: 0.807 },
    { id: 76, cls: 'dog', score: 56, iou: 0.488 },
    { id: 77, cls: 'dog', score: 55, iou: 0.266 },
    { id: 78, cls: 'dog', score: 53, iou: 0.384 },
    { id: 79, cls: 'dog', score: 51, iou: 0.504 },
    { id: 80, cls: 'dog', score: 49, iou: 0.373 },
    { id: 81, cls: 'dog', score: 48, iou: 0.423 },
    { id: 82, cls: 'dog', score: 47, iou: 0.43 },
    { id: 83, cls: 'dog', score: 44, iou: 0.574 },
    { id: 84, cls: 'dog', score: 42, iou: 0.18 },
    { id: 85, cls: 'dog', score: 41, iou: 0.795 },
    { id: 86, cls: 'dog', score: 39, iou: 0.751 },
    { id: 87, cls: 'dog', score: 36, iou: 0.778 },
    { id: 88, cls: 'dog', score: 35, iou: 0.317 },
    { id: 89, cls: 'dog', score: 31, iou: 0.365 },
    { id: 90, cls: 'dog', score: 29, iou: 0.804 },
    { id: 91, cls: 'dog', score: 28, iou: 0.45 },
    { id: 92, cls: 'dog', score: 27, iou: 0.826 },
    { id: 93, cls: 'dog', score: 26, iou: 0.301 },
    { id: 94, cls: 'dog', score: 25, iou: 0.203 },
    { id: 95, cls: 'dog', score: 19, iou: 0.278 },
    { id: 96, cls: 'dog', score: 15, iou: 0.357 },
    { id: 97, cls: 'car', score: 97, iou: 0.622 },
    { id: 98, cls: 'car', score: 95, iou: 0.624 },
    { id: 99, cls: 'car', score: 91, iou: 0.86 },
    { id: 100, cls: 'car', score: 90, iou: 0.74 },
    { id: 101, cls: 'car', score: 89, iou: 0.414 },
    { id: 102, cls: 'car', score: 88, iou: 0.224 },
    { id: 103, cls: 'car', score: 87, iou: 0.658 },
    { id: 104, cls: 'car', score: 85, iou: 0.773 },
    { id: 105, cls: 'car', score: 83, iou: 0.514 },
    { id: 106, cls: 'car', score: 81, iou: 0.572 },
    { id: 107, cls: 'car', score: 80, iou: 0.663 },
    { id: 108, cls: 'car', score: 78, iou: 0.577 },
    { id: 109, cls: 'car', score: 77, iou: 0.655 },
    { id: 110, cls: 'car', score: 76, iou: 0.835 },
    { id: 111, cls: 'car', score: 74, iou: 0.33 },
    { id: 112, cls: 'car', score: 73, iou: 0.504 },
    { id: 113, cls: 'car', score: 72, iou: 0.38 },
    { id: 114, cls: 'car', score: 71, iou: 0.504 },
    { id: 115, cls: 'car', score: 67, iou: 0.541 },
    { id: 116, cls: 'car', score: 66, iou: 0.797 },
    { id: 117, cls: 'car', score: 64, iou: 0.576 },
    { id: 118, cls: 'car', score: 62, iou: 0.699 },
    { id: 119, cls: 'car', score: 60, iou: 0.768 },
    { id: 120, cls: 'car', score: 59, iou: 0.414 },
    { id: 121, cls: 'car', score: 54, iou: 0.765 },
    { id: 122, cls: 'car', score: 52, iou: 0.352 },
    { id: 123, cls: 'car', score: 50, iou: 0.23 },
    { id: 124, cls: 'car', score: 49, iou: 0.855 },
    { id: 125, cls: 'car', score: 48, iou: 0.374 },
    { id: 126, cls: 'car', score: 45, iou: 0.195 },
    { id: 127, cls: 'car', score: 43, iou: 0.321 },
    { id: 128, cls: 'car', score: 41, iou: 0.327 },
    { id: 129, cls: 'car', score: 40, iou: 0.383 },
    { id: 130, cls: 'car', score: 38, iou: 0.359 },
    { id: 131, cls: 'car', score: 37, iou: 0.176 },
    { id: 132, cls: 'car', score: 36, iou: 0.663 },
    { id: 133, cls: 'car', score: 33, iou: 0.234 },
    { id: 134, cls: 'car', score: 32, iou: 0.548 },
    { id: 135, cls: 'car', score: 31, iou: 0.863 },
    { id: 136, cls: 'car', score: 28, iou: 0.598 },
    { id: 137, cls: 'car', score: 27, iou: 0.255 },
    { id: 138, cls: 'car', score: 25, iou: 0.469 },
    { id: 139, cls: 'car', score: 24, iou: 0.429 },
    { id: 140, cls: 'car', score: 23, iou: 0.417 },
    { id: 141, cls: 'car', score: 22, iou: 0.2 },
    { id: 142, cls: 'car', score: 19, iou: 0.368 },
    { id: 143, cls: 'car', score: 17, iou: 0.271 },
    { id: 144, cls: 'car', score: 15, iou: 0.271 },
    { id: 145, cls: 'person', score: 97, iou: 0.581 },
    { id: 146, cls: 'person', score: 96, iou: 0.681 },
    { id: 147, cls: 'person', score: 95, iou: 0.617 },
    { id: 148, cls: 'person', score: 93, iou: 0.86 },
    { id: 149, cls: 'person', score: 92, iou: 0.611 },
    { id: 150, cls: 'person', score: 90, iou: 0.88 },
    { id: 151, cls: 'person', score: 89, iou: 0.864 },
    { id: 152, cls: 'person', score: 87, iou: 0.293 },
    { id: 153, cls: 'person', score: 81, iou: 0.488 },
    { id: 154, cls: 'person', score: 80, iou: 0.216 },
    { id: 155, cls: 'person', score: 75, iou: 0.438 },
    { id: 156, cls: 'person', score: 74, iou: 0.234 },
    { id: 157, cls: 'person', score: 73, iou: 0.253 },
    { id: 158, cls: 'person', score: 71, iou: 0.745 },
    { id: 159, cls: 'person', score: 70, iou: 0.568 },
    { id: 160, cls: 'person', score: 69, iou: 0.181 },
    { id: 161, cls: 'person', score: 66, iou: 0.283 },
    { id: 162, cls: 'person', score: 65, iou: 0.653 },
    { id: 163, cls: 'person', score: 64, iou: 0.276 },
    { id: 164, cls: 'person', score: 63, iou: 0.462 },
    { id: 165, cls: 'person', score: 62, iou: 0.793 },
    { id: 166, cls: 'person', score: 61, iou: 0.608 },
    { id: 167, cls: 'person', score: 53, iou: 0.899 },
    { id: 168, cls: 'person', score: 52, iou: 0.749 },
    { id: 169, cls: 'person', score: 50, iou: 0.301 },
    { id: 170, cls: 'person', score: 46, iou: 0.367 },
    { id: 171, cls: 'person', score: 45, iou: 0.279 },
    { id: 172, cls: 'person', score: 44, iou: 0.686 },
    { id: 173, cls: 'person', score: 43, iou: 0.176 },
    { id: 174, cls: 'person', score: 42, iou: 0.873 },
    { id: 175, cls: 'person', score: 41, iou: 0.275 },
    { id: 176, cls: 'person', score: 40, iou: 0.172 },
    { id: 177, cls: 'person', score: 39, iou: 0.89 },
    { id: 178, cls: 'person', score: 38, iou: 0.191 },
    { id: 179, cls: 'person', score: 37, iou: 0.4 },
    { id: 180, cls: 'person', score: 36, iou: 0.276 },
    { id: 181, cls: 'person', score: 35, iou: 0.644 },
    { id: 182, cls: 'person', score: 34, iou: 0.281 },
    { id: 183, cls: 'person', score: 33, iou: 0.28 },
    { id: 184, cls: 'person', score: 31, iou: 0.356 },
    { id: 185, cls: 'person', score: 28, iou: 0.271 },
    { id: 186, cls: 'person', score: 27, iou: 0.719 },
    { id: 187, cls: 'person', score: 25, iou: 0.772 },
    { id: 188, cls: 'person', score: 22, iou: 0.578 },
    { id: 189, cls: 'person', score: 18, iou: 0.25 },
    { id: 190, cls: 'person', score: 17, iou: 0.158 },
    { id: 191, cls: 'person', score: 16, iou: 0.308 },
    { id: 192, cls: 'person', score: 15, iou: 0.263 },
  ];

  var PRESETS = [
    { id: 'perfect', label: '完美重合', pred: { x: 20, y: 20, w: 40, h: 40 } },
    { id: 'slight', label: '差一点', pred: { x: 24, y: 28, w: 40, h: 40 } },
    { id: 'large', label: '框太大', pred: { x: 8, y: 8, w: 64, h: 64 } },
    { id: 'small', label: '框太小', pred: { x: 32, y: 32, w: 16, h: 16 } },
    { id: 'missed', label: '擦肩而过', pred: { x: 35, y: 30, w: 40, h: 40 } }
  ];

  var TAU_DEFAULT = 0.5;
  var TAU_MIN = 0.3;
  var TAU_MAX = 0.9;
  var CONF_DEFAULT = 65;
  var CONF_MIN = 0;
  var CONF_MAX = 100;

  /* iou >= tau is the hit gate; a small tolerance keeps an exactly-equal
     ratio (e.g. 1280/1920 vs tau 2/3) from flipping to FP on float noise. */
  var HIT_EPS = 1e-9;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function toNumberOr(value, fallback) {
    if (value === null || value === undefined || value === '') { return fallback; }
    var n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function normalizeTau(value) {
    if (value === null || value === undefined || value === '') { return TAU_DEFAULT; }
    var n = Number(value);
    if (!Number.isFinite(n)) { return TAU_DEFAULT; }
    return clamp(n, TAU_MIN, TAU_MAX);
  }

  function normalizeConf(value) {
    if (value === null || value === undefined || value === '') { return CONF_DEFAULT; }
    var n = Number(value);
    if (!Number.isFinite(n)) { return CONF_DEFAULT; }
    return clamp(n, CONF_MIN, CONF_MAX);
  }

  function normalizePred(pred) {
    var src = (pred && typeof pred === 'object') ? pred : {};
    return {
      x: toNumberOr(src.x, PRED_DEFAULT.x),
      y: toNumberOr(src.y, PRED_DEFAULT.y),
      w: toNumberOr(src.w, PRED_DEFAULT.w),
      h: toNumberOr(src.h, PRED_DEFAULT.h)
    };
  }

  function rectArea(rect) {
    return Math.max(0, Number(rect && rect.w) || 0) * Math.max(0, Number(rect && rect.h) || 0);
  }

  function intersectionArea(a, b) {
    var aw = Math.max(0, Number(a.w) || 0);
    var ah = Math.max(0, Number(a.h) || 0);
    var bw = Math.max(0, Number(b.w) || 0);
    var bh = Math.max(0, Number(b.h) || 0);
    var w = Math.max(0, Math.min(a.x + aw, b.x + bw) - Math.max(a.x, b.x));
    var h = Math.max(0, Math.min(a.y + ah, b.y + bh) - Math.max(a.y, b.y));
    return w * h;
  }

  /* The area ledger: gtArea, predArea, inter, union, iou, predOnly, gtOnly
     and the same IoU as a 0–100 percent. Always finite, never negative. */
  function computeOverlap(gt, pred) {
    var g = gt || GT_DEFAULT;
    var p = pred || PRED_DEFAULT;
    var gtArea = rectArea(g);
    var predArea = rectArea(p);
    var inter = intersectionArea(g, p);
    var union = gtArea + predArea - inter;
    var iou = union > 0 ? inter / union : 0;
    return {
      gtArea: gtArea,
      predArea: predArea,
      inter: inter,
      union: union,
      iou: iou,
      predOnly: predArea - inter,
      gtOnly: gtArea - inter,
      iouPercent: iou * 100
    };
  }

  /* All-point interpolated PR curve.
     raw   — one point after every prediction (score desc, id asc).
     curve — (0, max precision) then one point per unique recall > 0, with
             precision = max precision at any recall >= r.
     ap    — area under that envelope, integrated only up to max recall. */
  function buildCurve(raw) {
    var maxPrecision = 0;
    raw.forEach(function (point) {
      if (point.precision > maxPrecision) { maxPrecision = point.precision; }
    });

    var recalls = [];
    raw.forEach(function (point) {
      if (point.recall <= 0) { return; }
      var seen = false;
      for (var i = 0; i < recalls.length; i += 1) {
        if (Math.abs(recalls[i] - point.recall) <= 1e-12) { seen = true; break; }
      }
      if (!seen) { recalls.push(point.recall); }
    });
    recalls.sort(function (a, b) { return a - b; });

    var curve = [{ recall: 0, precision: maxPrecision }];
    recalls.forEach(function (r) {
      var envelope = 0;
      raw.forEach(function (point) {
        if (point.recall >= r - 1e-12 && point.precision > envelope) {
          envelope = point.precision;
        }
      });
      curve.push({ recall: r, precision: envelope });
    });
    return curve;
  }

  function areaUnderCurve(curve) {
    var ap = 0;
    for (var i = 1; i < curve.length; i += 1) {
      ap += (curve[i].recall - curve[i - 1].recall) * curve[i].precision;
    }
    return ap;
  }

  function findActive() {
    for (var i = 0; i < PREDICTIONS.length; i += 1) {
      if (PREDICTIONS[i].active) { return PREDICTIONS[i]; }
    }
    return null;
  }

  function evaluate(options) {
    var opts = options || {};
    var tau = normalizeTau(opts.tau);
    var conf = normalizeConf(opts.conf);
    var pred = normalizePred(opts.pred);
    var overlap = computeOverlap(GT_DEFAULT, pred);
    var activeDef = findActive();

    var classes = CLASSES.map(function (cls) {
      var rows = PREDICTIONS.filter(function (p) { return p.cls === cls.key; }).map(function (p) {
        var iou = p.active ? overlap.iou : p.iou;
        return {
          id: p.id,
          score: p.score,
          iou: iou,
          hit: iou + HIT_EPS >= tau,
          adopted: p.score >= conf,
          cls: p.cls,
          active: !!p.active
        };
      });
      rows.sort(function (a, b) { return b.score - a.score || a.id - b.id; });

      /* One-to-one matching against the GT_PER_CLASS slots: a GT slot can
         match at most one prediction. Walk predictions in rank order; after
         GT_PER_CLASS eligible predictions have matched, any later eligible
         prediction is a false positive. This keeps recall <= 1 and FN >= 0. */
      var matched = 0;
      rows.forEach(function (p) {
        if (p.hit && matched < GT_PER_CLASS) {
          matched += 1;
        } else {
          p.hit = false;
        }
      });

      var tpAll = 0;
      var fpAll = 0;
      var raw = rows.map(function (p) {
        if (p.hit) { tpAll += 1; } else { fpAll += 1; }
        return {
          id: p.id,
          score: p.score,
          hit: p.hit,
          tp: tpAll,
          fp: fpAll,
          recall: tpAll / GT_PER_CLASS,
          precision: tpAll + fpAll > 0 ? tpAll / (tpAll + fpAll) : 0
        };
      });

      var curve = buildCurve(raw);
      var ap = areaUnderCurve(curve);

      var kept = 0;
      var tp = 0;
      var fp = 0;
      rows.forEach(function (p) {
        if (p.adopted) {
          kept += 1;
          if (p.hit) { tp += 1; } else { fp += 1; }
        }
      });
      var fn = GT_PER_CLASS - tp;
      var precision = kept > 0 ? tp / kept : 0;
      var recall = GT_PER_CLASS > 0 ? tp / GT_PER_CLASS : 0;
      var f1 = precision + recall > 0
        ? (2 * precision * recall) / (precision + recall)
        : 0;
      var workingPoint = {
        recall: recall,
        precision: precision,
        f1: f1,
        tp: tp,
        fp: fp,
        fn: fn,
        kept: kept,
        conf: conf
      };

      return {
        key: cls.key,
        label: cls.label,
        en: cls.en,
        short: cls.short,
        gtCount: GT_PER_CLASS,
        predictions: rows,
        raw: raw,
        curve: curve,
        ap: ap,
        tp: tp,
        fp: fp,
        fn: fn,
        kept: kept,
        precision: precision,
        recall: recall,
        f1: f1,
        workingPoint: workingPoint
      };
    });

    var activeClassResult = null;
    for (var i = 0; i < classes.length; i += 1) {
      if (classes[i].key === activeDef.cls) { activeClassResult = classes[i]; break; }
    }

    var activeRow = null;
    for (var j = 0; j < activeClassResult.predictions.length; j += 1) {
      if (activeClassResult.predictions[j].id === activeDef.id) {
        activeRow = activeClassResult.predictions[j];
        break;
      }
    }

    var map = 0;
    classes.forEach(function (c) { map += c.ap; });
    map = classes.length ? map / classes.length : 0;

    return {
      overlap: overlap,
      tau: tau,
      conf: conf,
      activeId: activeDef.id,
      activeClass: activeDef.cls,
      active: {
        id: activeDef.id,
        score: activeDef.score,
        iou: overlap.iou,
        cls: activeDef.cls,
        hit: activeRow.hit,
        adopted: activeRow.adopted
      },
      classes: classes,
      activeClassResult: activeClassResult,
      map: map,
      gt: GT_DEFAULT,
      pred: pred
    };
  }

  var api = {
    CLASSES: CLASSES,
    PREDICTIONS: PREDICTIONS,
    GT_DEFAULT: GT_DEFAULT,
    PRED_DEFAULT: PRED_DEFAULT,
    PRESETS: PRESETS,
    GT_COUNT: GT_COUNT,
    GT_PER_CLASS: GT_PER_CLASS,
    clamp: clamp,
    computeOverlap: computeOverlap,
    evaluate: evaluate
  };

  root.CVMetrics = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
