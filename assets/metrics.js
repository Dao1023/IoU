/* =========================================================================
   CV METRICS LAB — pure metric functions
   No DOM access. Works in the browser (window.CVMetrics) and in Node
   (require('./assets/metrics.js')).

   Coordinate system for the IoU lab: 0–100 on both axes, canvas area 10,000.
   ========================================================================= */
(function (root) {
  'use strict';

  var CANVAS_AREA = 10000;
  var TOTAL_GT = 12;

  /* 17 predictions, sorted by confidence (descending).
     hit = 1 means the prediction matches a ground-truth box at IoU >= 0.5
     (the fixed classroom dataset used by the threshold lab). */
  var PREDICTIONS = [
    { score: 97, hit: 1 },
    { score: 94, hit: 1 },
    { score: 90, hit: 0 },
    { score: 88, hit: 1 },
    { score: 84, hit: 1 },
    { score: 79, hit: 0 },
    { score: 75, hit: 1 },
    { score: 71, hit: 1 },
    { score: 67, hit: 0 },
    { score: 62, hit: 1 },
    { score: 58, hit: 1 },
    { score: 53, hit: 0 },
    { score: 47, hit: 1 },
    { score: 41, hit: 1 },
    { score: 36, hit: 0 },
    { score: 29, hit: 1 },
    { score: 18, hit: 1 }
  ].map(function (p, i) {
    return { id: i + 1, score: p.score, hit: !!p.hit };
  });

  var GT_DEFAULT = { x: 20, y: 20, w: 40, h: 40 };
  var PRED_DEFAULT = { x: 24, y: 28, w: 40, h: 40 };

  var PRESETS = [
    { id: 'perfect', label: '完美命中', pred: { x: 20, y: 20, w: 40, h: 40 } },
    { id: 'offset', label: '差一点', pred: { x: 24, y: 28, w: 40, h: 40 } },
    { id: 'large', label: '框太大', pred: { x: 8, y: 8, w: 64, h: 64 } },
    { id: 'small', label: '框太小', pred: { x: 32, y: 32, w: 16, h: 16 } },
    { id: 'miss', label: '完全错过', pred: { x: 66, y: 66, w: 28, h: 28 } }
  ];

  var AP_BY_CLASS = [
    { key: 'cat', label: '猫', en: 'cat', ap: 0.91 },
    { key: 'dog', label: '狗', en: 'dog', ap: 0.74 },
    { key: 'car', label: '汽车', en: 'car', ap: 0.86 },
    { key: 'person', label: '行人', en: 'person', ap: 0.69 }
  ];

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function rectArea(rect) {
    return Math.max(0, rect.w) * Math.max(0, rect.h);
  }

  function intersectionArea(a, b) {
    var w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    var h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return w * h;
  }

  function unionArea(a, b) {
    return rectArea(a) + rectArea(b) - intersectionArea(a, b);
  }

  /* Single-box classroom model: TP/FP/FN are measured by AREA, not by count. */
  function computeIoU(gt, pred) {
    var inter = intersectionArea(gt, pred);
    var gtArea = rectArea(gt);
    var predArea = rectArea(pred);
    var union = gtArea + predArea - inter;
    var iou = union > 0 ? inter / union : 0;
    var precision = predArea > 0 ? inter / predArea : 0;
    var recall = gtArea > 0 ? inter / gtArea : 0;
    var f1 = precision + recall > 0
      ? (2 * precision * recall) / (precision + recall)
      : 0;
    var dice = gtArea + predArea > 0
      ? (2 * inter) / (gtArea + predArea)
      : 0;

    return {
      inter: inter,
      union: union,
      gtArea: gtArea,
      predArea: predArea,
      iou: iou,
      precision: precision,
      recall: recall,
      f1: f1,
      dice: dice,
      tp: inter,
      fp: Math.max(0, predArea - inter),
      fn: Math.max(0, gtArea - inter),
      tn: Math.max(0, CANVAS_AREA - union)
    };
  }

  function evaluateIou(iou, threshold) {
    var pass = iou >= threshold;
    return {
      pass: pass,
      verdict: pass ? 'TP' : 'FP',
      text: 'IoU ' + iou.toFixed(2) + (pass ? ' ≥ ' : ' < ') +
        Number(threshold).toFixed(2) + ' → 判为 ' + (pass ? 'TP' : 'FP')
    };
  }

  /* Threshold lab. `threshold` is 0–100, compared with integer confidence
     scores. Predictions with score >= threshold are adopted. */
  function computeAtThreshold(threshold) {
    var t = clamp(Number(threshold) || 0, 0, 100);
    var k = 0;
    var tp = 0;
    var fp = 0;
    var predictions = PREDICTIONS.map(function (p) {
      var adopted = p.score >= t;
      if (adopted) {
        k += 1;
        if (p.hit) { tp += 1; } else { fp += 1; }
      }
      return {
        id: p.id,
        score: p.score,
        hit: p.hit,
        adopted: adopted
      };
    });
    var fn = TOTAL_GT - tp;
    var precision = k > 0 ? tp / k : 0;
    var recall = TOTAL_GT > 0 ? tp / TOTAL_GT : 0;
    var f1 = precision + recall > 0
      ? (2 * precision * recall) / (precision + recall)
      : 0;

    return {
      threshold: t,
      k: k,
      total: PREDICTIONS.length,
      tp: tp,
      fp: fp,
      fn: fn,
      precision: precision,
      recall: recall,
      f1: f1,
      predictions: predictions
    };
  }

  /* Raw prefix points plus the all-point-interpolated PR curve.
     AP = Σ (Rₙ − Rₙ₋₁) · P_interp(Rₙ). */
  function prCurve(predictions) {
    var preds = predictions || PREDICTIONS;
    var tp = 0;
    var fp = 0;
    var raw = preds.map(function (p) {
      if (p.hit) { tp += 1; } else { fp += 1; }
      return {
        id: p.id,
        score: p.score,
        hit: !!p.hit,
        tp: tp,
        fp: fp,
        recall: tp / TOTAL_GT,
        precision: tp + fp > 0 ? tp / (tp + fp) : 0
      };
    });

    var recalls = [];
    raw.forEach(function (point) {
      if (recalls.indexOf(point.recall) === -1) { recalls.push(point.recall); }
    });
    recalls.sort(function (a, b) { return a - b; });

    var maxPrecision = raw.reduce(function (m, point) {
      return Math.max(m, point.precision);
    }, 0);

    var curve = [{ recall: 0, precision: maxPrecision }];
    recalls.forEach(function (r) {
      if (r <= 0) { return; }
      var envelope = 0;
      raw.forEach(function (point) {
        if (point.recall >= r - 1e-9) {
          envelope = Math.max(envelope, point.precision);
        }
      });
      curve.push({ recall: r, precision: envelope });
    });

    var ap = 0;
    for (var i = 1; i < curve.length; i += 1) {
      ap += (curve[i].recall - curve[i - 1].recall) * curve[i].precision;
    }

    return { raw: raw, curve: curve, ap: ap };
  }

  function computeAP(predictions) {
    return prCurve(predictions).ap;
  }

  function computeMAP(classes) {
    var rows = classes || AP_BY_CLASS;
    if (!rows.length) { return 0; }
    var sum = rows.reduce(function (acc, row) { return acc + row.ap; }, 0);
    return sum / rows.length;
  }

  var api = {
    CANVAS_AREA: CANVAS_AREA,
    TOTAL_GT: TOTAL_GT,
    PREDICTIONS: PREDICTIONS,
    GT_DEFAULT: GT_DEFAULT,
    PRED_DEFAULT: PRED_DEFAULT,
    PRESETS: PRESETS,
    AP_BY_CLASS: AP_BY_CLASS,
    clamp: clamp,
    rectArea: rectArea,
    intersectionArea: intersectionArea,
    unionArea: unionArea,
    computeIoU: computeIoU,
    evaluateIou: evaluateIou,
    computeAtThreshold: computeAtThreshold,
    computePR: computeAtThreshold,
    prAtThreshold: computeAtThreshold,
    computeAP: computeAP,
    computeMAP: computeMAP,
    prCurve: prCurve
  };

  root.CVMetrics = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
