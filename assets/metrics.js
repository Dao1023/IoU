/* =========================================================================
   指标推导台 — pure metric derivation engine
   No DOM access. Works in the browser (window.CVMetrics) and in Node
   (require('./assets/metrics.js')).

   One state, one chain: evaluate({pred, tau, conf}) derives the overlap
   ledger, the per-class TP/FP/FN working point, the all-point interpolated
   PR curve, AP and mAP from real COCO detections and ground truth.

   The data module (metrics-data.js) supplies the frozen real-data slice:
   every class has a different number of GT boxes across 500 COCO images.
   Matching is one-to-one: each GT box can answer at most one detection.

   Coordinate system: 0–100 on both axes for the active box only. All other
   boxes remain in original COCO image pixels (the two agree under an
   aspect-preserving affine map, so IoU is unchanged).
   ========================================================================= */
(function (root) {
  'use strict';

  function loadData() {
    if (root && root.CVMetricsData) { return root.CVMetricsData; }
    if (typeof require === 'function') { return require('./metrics-data.js'); }
    throw new Error('CVMetricsData is missing: load assets/metrics-data.js first.');
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function toNumberOr(value, fallback) {
    if (value === null || value === undefined || value === '') { return fallback; }
    var n = Number(value);
    return Number.isFinite(n) ? n : fallback;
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
    var g = gt || { x: 0, y: 0, w: 0, h: 0 };
    var p = pred || g;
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

  /* All-point interpolated PR curve (VOC-style, no 101-threshold sampling).
     raw   — one point after every prediction (score desc, id asc).
     curve — (0, max precision) then one point per unique recall > 0, with
             precision = max precision at any recall >= r.
     ap    — area under that envelope, integrated only up to max recall. */
  function buildCurve(raw) {
    var n = raw.length;
    if (!n) { return [{ recall: 0, precision: 0 }]; }

    /* Matching emits raw points in nondecreasing recall order (TP only ever
       grows). A suffix maximum gives every unique recall its envelope value
       in one backward pass instead of rescanning the list per point. */
    var suffixMax = new Array(n);
    var running = 0;
    for (var i = n - 1; i >= 0; i -= 1) {
      if (raw[i].precision > running) { running = raw[i].precision; }
      suffixMax[i] = running;
    }
    var maxPrecision = suffixMax[0];

    var recalls = [];
    for (var j = 0; j < n; j += 1) {
      var recall = raw[j].recall;
      if (recall <= 0) { continue; }
      if (!recalls.length || Math.abs(recalls[recalls.length - 1] - recall) > 1e-12) {
        recalls.push(recall);
      }
    }

    var curve = [{ recall: 0, precision: maxPrecision }];
    var cursor = 0;
    for (var k = 0; k < recalls.length; k += 1) {
      var r = recalls[k];
      while (cursor < n && raw[cursor].recall < r - 1e-12) { cursor += 1; }
      curve.push({ recall: r, precision: cursor < n ? suffixMax[cursor] : 0 });
    }
    return curve;
  }

  function areaUnderCurve(curve) {
    var ap = 0;
    for (var i = 1; i < curve.length; i += 1) {
      ap += (curve[i].recall - curve[i - 1].recall) * curve[i].precision;
    }
    return ap;
  }

  function rounded(n) { return Math.round(Number(n) * 100) / 100; }

  /* Build the pure evaluator over one frozen data object. Exported so the
     unit tests can also feed tiny synthetic fixtures for matching edges. */
  function createEngine(data) {
    if (!data || !Array.isArray(data.classes)) {
      throw new Error('CVMetrics: metrics-data.js must export classes and gtByClass.');
    }

    var DATASET = data.dataset || {};
    var CLASSES = data.classes.map(function (c) {
      return { key: c.key, label: c.label, en: c.en, short: c.short };
    });
    var GT_BY_CLASS = data.gtByClass || {};
    var PREDICTIONS = (data.predictions || []).map(function (p) {
      return {
        id: p.id, cls: p.cls, score: Number(p.score), imageId: p.imageId,
        x: p.x, y: p.y, w: p.w, h: p.h, active: !!p.active
      };
    });
    var ACTIVE = null;
    for (var ai = 0; ai < PREDICTIONS.length; ai += 1) {
      if (PREDICTIONS[ai].id === data.activeId || PREDICTIONS[ai].active) { ACTIVE = PREDICTIONS[ai]; break; }
    }
    if (!ACTIVE) { throw new Error('CVMetrics: no active prediction in metrics-data.js.'); }

    var GT_DEFAULT = data.activeGt || { x: 0, y: 0, w: 0, h: 0 };
    var PRED_DEFAULT = data.activePred || { x: ACTIVE.x, y: ACTIVE.y, w: ACTIVE.w, h: ACTIVE.h };
    var ACTIVE_GT_ID = data.activeGtId === undefined ? 'active-gt' : data.activeGtId;

    var gtsByImage = {};
    var gtCounts = {};
    var totalGt = 0;
    CLASSES.forEach(function (cls) {
      var arr = GT_BY_CLASS[cls.key] || [];
      gtCounts[cls.key] = arr.length;
      totalGt += arr.length;
      var map = {};
      arr.forEach(function (g) {
        var k = String(g.imageId);
        if (!map[k]) { map[k] = []; }
        map[k].push(g);
      });
      gtsByImage[cls.key] = map;
    });

    /* Candidate overlaps for ordinary detection boxes are static. Compute
       every candidate once (not once per slider event). The active box is
       special: its geometry is state.pred, re-measured on every evaluate. */
    var candidatesById = {};
    var bestIouById = {};
    PREDICTIONS.forEach(function (p) {
      if (p.id === ACTIVE.id) { return; }
      var all = (gtsByImage[p.cls] && gtsByImage[p.cls][String(p.imageId)]) || [];
      var list = [];
      for (var i = 0; i < all.length; i += 1) {
        var iou = computeOverlap(all[i], p).iou;
        if (iou > 0) { list.push({ gtId: all[i].id, iou: iou }); }
      }
      list.sort(function (a, b) { return b.iou - a.iou || a.gtId - b.gtId; });
      candidatesById[p.id] = list;
      bestIouById[p.id] = list.length ? list[0].iou : 0;
    });

    /* All active-class GT boxes in the active image, normalised to the same
       0–100 canvas (same single linear transform as activeGt/activePred). */
    var ACTIVE_GTS = [];
    if (data.activeImage && Array.isArray(data.activeImage.gtCandidates) && data.activeImage.gtCandidates.length) {
      ACTIVE_GTS = data.activeImage.gtCandidates.map(function (g) {
        return { id: g.id, x: g.x, y: g.y, w: g.w, h: g.h };
      });
    } else if (data.activeView) {
      var view = data.activeView;
      var rawGts = (gtsByImage[ACTIVE.cls] && gtsByImage[ACTIVE.cls][String(ACTIVE.imageId)]) || [];
      ACTIVE_GTS = rawGts.map(function (g) {
        return { id: g.id, x: g.x * view.scale + view.offsetX, y: g.y * view.scale + view.offsetY,
          w: g.w * view.scale, h: g.h * view.scale };
      });
    } else {
      ACTIVE_GTS = [{ id: ACTIVE_GT_ID, x: GT_DEFAULT.x, y: GT_DEFAULT.y, w: GT_DEFAULT.w, h: GT_DEFAULT.h }];
    }

    var sortedByClass = {};
    CLASSES.forEach(function (cls) {
      sortedByClass[cls.key] = PREDICTIONS.filter(function (p) { return p.cls === cls.key; })
        .sort(function (a, b) { return b.score - a.score || a.id - b.id; });
    });

    /* Presets are derived from the frozen real active GT, never from fake
       geometry constants. All values stay on the 0–100 canvas. */
    var g = GT_DEFAULT;
    var cx = g.x + g.w / 2;
    var cy = g.y + g.h / 2;
    var big = Math.min(100, rounded(g.w * 1.45));
    var small = rounded(g.w * 0.42);
    var shift = g.x + g.w * 0.56 + g.w <= 100 ? g.x + g.w * 0.56 : g.x - g.w * 0.56;
    var PRESETS = [
      { id: 'perfect', label: '完美重合', pred: { x: g.x, y: g.y, w: g.w, h: g.h } },
      { id: 'slight', label: '差一点', pred: { x: PRED_DEFAULT.x, y: PRED_DEFAULT.y, w: PRED_DEFAULT.w, h: PRED_DEFAULT.h } },
      { id: 'large', label: '框太大', pred: { x: rounded(Math.max(0, Math.min(100 - big, cx - big / 2))), y: rounded(Math.max(0, Math.min(100 - g.h * 1.45, cy - g.h * 1.45 / 2))), w: big, h: rounded(g.h * 1.45) } },
      { id: 'small', label: '框太小', pred: { x: rounded(cx - small / 2), y: rounded(cy - small / 2), w: small, h: small } },
      { id: 'missed', label: '擦肩而过', pred: { x: rounded(Math.max(0, Math.min(100 - g.w, shift))), y: g.y, w: g.w, h: g.h } }
    ];

    var TAU_DEFAULT = 0.5;
    var TAU_MIN = 0.3;
    var TAU_MAX = 0.9;
    var CONF_DEFAULT = 65;
    var CONF_MIN = 0;
    var CONF_MAX = 100;
    var HIT_EPS = 1e-9;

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

    function candidateListFor(activePred, overlap) {
      var list = [];
      for (var i = 0; i < ACTIVE_GTS.length; i += 1) {
        var gg = ACTIVE_GTS[i];
        var val = (ACTIVE_GTS.length === 1 && Math.abs(gg.x - GT_DEFAULT.x) < 1e-9 && Math.abs(gg.y - GT_DEFAULT.y) < 1e-9)
          ? overlap.iou : computeOverlap(gg, activePred).iou;
        list.push({ gtId: gg.id, iou: val });
      }
      list.sort(function (a, b) { return b.iou - a.iou || a.gtId - b.gtId; });
      return list;
    }

    var activeClassIndex = 0;
    for (var aci = 0; aci < CLASSES.length; aci += 1) {
      if (CLASSES[aci].key === ACTIVE.cls) { activeClassIndex = aci; break; }
    }

    /* Geometry + tau determine matching, hit flags, raw curves, AP and mAP.
       Confidence only selects which of those frozen rows are adopted, i.e.
       the working point. Keep the last base so a confidence drag evaluates
       once and then derives the cheap part. */
    var baseCacheKey = null;
    var baseCache = null;

    function buildBase(tau, pred) {
      var overlap = computeOverlap(GT_DEFAULT, pred);
      var activeCandidates = candidateListFor(pred, overlap);
      var entries = CLASSES.map(function (cls) {
        var gtCount = gtCounts[cls.key] || 0;
        var group = sortedByClass[cls.key] || [];
        var used = Object.create(null);
        var tpAll = 0;
        var fpAll = 0;
        var rows = [];
        var raw = [];

        for (var i = 0; i < group.length; i += 1) {
          var p = group[i];
          var candidates = p.id === ACTIVE.id ? activeCandidates : (candidatesById[p.id] || []);
          var best = -1;
          var bestId = null;
          for (var c = 0; c < candidates.length; c += 1) {
            var cand = candidates[c];
            if (used[cand.gtId]) { continue; }
            if (cand.iou > best) { best = cand.iou; bestId = cand.gtId; }
          }
          var hit = best >= 0 && best + HIT_EPS >= tau;
          if (hit) { used[bestId] = true; }
          var displayIou = p.id === ACTIVE.id ? overlap.iou : (bestIouById[p.id] || 0);
          rows.push({
            id: p.id, score: p.score, iou: displayIou, hit: hit, adopted: false,
            cls: p.cls, active: p.id === ACTIVE.id
          });
          if (hit) { tpAll += 1; } else { fpAll += 1; }
          raw.push({
            id: p.id, score: p.score, hit: hit, tp: tpAll, fp: fpAll,
            recall: gtCount > 0 ? tpAll / gtCount : 0,
            precision: tpAll + fpAll > 0 ? tpAll / (tpAll + fpAll) : 0
          });
        }

        var curve = buildCurve(raw);
        return {
          key: cls.key, label: cls.label, en: cls.en, short: cls.short,
          gtCount: gtCount, rows: rows, raw: raw, curve: curve,
          ap: areaUnderCurve(curve)
        };
      });

      var map = 0;
      for (var mi = 0; mi < entries.length; mi += 1) { map += entries[mi].ap; }
      map = entries.length ? map / entries.length : 0;
      return { tau: tau, pred: pred, overlap: overlap, entries: entries, map: map };
    }

    function applyConf(base, conf) {
      var classes = new Array(base.entries.length);
      var activeClassResult = null;
      for (var ci = 0; ci < base.entries.length; ci += 1) {
        var entry = base.entries[ci];
        var source = entry.rows;
        var rows = new Array(source.length);
        var kept = 0;
        var tp = 0;
        var fp = 0;
        for (var i = 0; i < source.length; i += 1) {
          var row = source[i];
          var adopted = row.score >= conf;
          if (adopted) {
            kept += 1;
            if (row.hit) { tp += 1; } else { fp += 1; }
          }
          rows[i] = {
            id: row.id, score: row.score, iou: row.iou, hit: row.hit, adopted: adopted,
            cls: row.cls, active: row.active
          };
        }
        var gtCount = entry.gtCount;
        var fn = gtCount - tp;
        var precision = kept > 0 ? tp / kept : 0;
        var recall = gtCount > 0 ? tp / gtCount : 0;
        var f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
        var classResult = {
          key: entry.key, label: entry.label, en: entry.en, short: entry.short,
          gtCount: gtCount, predictions: rows, raw: entry.raw, curve: entry.curve, ap: entry.ap,
          tp: tp, fp: fp, fn: fn, kept: kept,
          precision: precision, recall: recall, f1: f1,
          workingPoint: { recall: recall, precision: precision, f1: f1, tp: tp, fp: fp, fn: fn, kept: kept, conf: conf }
        };
        classes[ci] = classResult;
        if (ci === activeClassIndex) { activeClassResult = classResult; }
      }

      var activeRow = activeClassResult.predictions.filter(function (p) { return p.id === ACTIVE.id; })[0];
      return {
        overlap: Object.assign({}, base.overlap), tau: base.tau, conf: conf,
        activeId: ACTIVE.id, activeClass: ACTIVE.cls,
        active: { id: ACTIVE.id, score: ACTIVE.score, iou: base.overlap.iou, cls: ACTIVE.cls,
          hit: activeRow.hit, adopted: activeRow.adopted },
        classes: classes, activeClassResult: activeClassResult,
        map: base.map, gt: GT_DEFAULT,
        pred: { x: base.pred.x, y: base.pred.y, w: base.pred.w, h: base.pred.h }
      };
    }

    function evaluate(options) {
      var opts = options || {};
      var tau = normalizeTau(opts.tau);
      var conf = normalizeConf(opts.conf);
      var pred = normalizePred(opts.pred);
      var key = tau + '|' + pred.x + '|' + pred.y + '|' + pred.w + '|' + pred.h;
      if (key !== baseCacheKey) {
        baseCache = buildBase(tau, pred);
        baseCacheKey = key;
      }
      return applyConf(baseCache, conf);
    }

    return {
      CLASSES: CLASSES, PREDICTIONS: PREDICTIONS,
      DATASET: DATASET,
      GT_DEFAULT: GT_DEFAULT, PRED_DEFAULT: PRED_DEFAULT,
      PRESETS: PRESETS, GT_COUNT: totalGt,
      ACTIVE_IMAGE: data.activeImage || null,
      clamp: clamp, computeOverlap: computeOverlap, evaluate: evaluate
    };
  }

  var DATA = loadData();
  var api = createEngine(DATA);
  api.createEngine = createEngine;

  root.CVMetrics = api;
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
})(typeof window !== 'undefined' ? window : globalThis);
