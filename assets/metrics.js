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

  var GT_PER_CLASS = 3;
  var GT_COUNT = 12;

  /* 17 predictions: class, confidence score, static IoU. Exactly one is
     "active" (id 3, cat, score 84) — its IoU always comes from the live
     overlap between GT_DEFAULT and the draggable pred box. */
  var PREDICTIONS = [
    { id: 1, cls: 'cat', score: 96, iou: 0.91 },
    { id: 2, cls: 'cat', score: 88, iou: 0.38 },
    { id: 3, cls: 'cat', score: 84, iou: null, active: true, label: '活预测' },
    { id: 4, cls: 'cat', score: 73, iou: 0.68 },
    { id: 5, cls: 'cat', score: 58, iou: 0.42 },
    { id: 6, cls: 'dog', score: 94, iou: 0.43 },
    { id: 7, cls: 'dog', score: 86, iou: 0.84 },
    { id: 8, cls: 'dog', score: 77, iou: 0.72 },
    { id: 9, cls: 'dog', score: 69, iou: 0.57 },
    { id: 10, cls: 'car', score: 92, iou: 0.71 },
    { id: 11, cls: 'car', score: 85, iou: 0.86 },
    { id: 12, cls: 'car', score: 74, iou: 0.44 },
    { id: 13, cls: 'car', score: 61, iou: 0.59 },
    { id: 14, cls: 'person', score: 90, iou: 0.74 },
    { id: 15, cls: 'person', score: 81, iou: 0.42 },
    { id: 16, cls: 'person', score: 72, iou: 0.61 },
    { id: 17, cls: 'person', score: 60, iou: 0.39 }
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
