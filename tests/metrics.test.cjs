'use strict';

/* Unit tests for the pure metric-derivation engine (assets/metrics.js).
   Run: node --test tests/metrics.test.cjs

   The frozen dataset is a real COCO val2017 slice with real Faster R-CNN
   predictions. These tests check the data contract, the IoU arithmetic,
   greedy one-to-one matching (on a small explicit fixture), all-point AP,
   and the invariants exposed by the sliders. */

const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../assets/metrics-data.js');
const M = require('../assets/metrics.js');

function close(actual, expected, msg, eps) {
  const tol = eps === undefined ? 1e-9 : eps;
  assert.equal(typeof actual, 'number', (msg || 'value') + ': expected a number, got ' + actual);
  assert.ok(Number.isFinite(actual), (msg || 'value') + ': expected a finite number, got ' + actual);
  assert.ok(
    Math.abs(actual - expected) <= tol,
    (msg || 'value') + ': expected ' + expected + ', got ' + actual
  );
}

function classResult(res, key) {
  return res.classes.find((c) => c.key === key);
}

const EXPECTED_CLASSES = ['person', 'car', 'chair', 'bottle', 'book', 'cup', 'dining_table', 'bowl'];

test('frozen data contract: real COCO val2017 slice, 500 images, eight uneven classes', () => {
  assert.match(M.DATASET.name, /COCO val2017/);
  assert.equal(M.DATASET.imageCount, 500);
  assert.equal(M.DATASET.fullImages, 5000);
  assert.equal(M.DATASET.fullAnnotations, 36781);
  assert.equal(M.DATASET.fullClasses, 80);
  assert.equal(M.DATASET.model, 'Faster R-CNN ResNet-50 FPN v2 (torchvision)');
  assert.match(M.DATASET.weights, /FasterRCNN_ResNet50_FPN_V2_Weights/);
  assert.match(M.DATASET.annotationSha256, /^[0-9a-f]{64}$/);
  assert.match(M.DATASET.weightsSha256, /^[0-9a-f]{64}$/);

  assert.deepEqual(M.CLASSES.map((c) => c.key), EXPECTED_CLASSES);
  for (const c of M.CLASSES) {
    assert.ok(c.label && c.en && c.short, 'class ' + c.key + ' needs label/en/short');
  }

  const gtCount = M.CLASSES.reduce((sum, c) => sum + D.gtByClass[c.key].length, 0);
  assert.equal(M.GT_COUNT, gtCount);
  assert.equal(M.GT_COUNT, M.DATASET.gtCount);
  assert.equal(M.PREDICTIONS.length, M.DATASET.predictionCount);
  assert.ok(M.GT_COUNT > 500, 'real slice has substantial ground truth');
  assert.ok(M.PREDICTIONS.length > M.GT_COUNT, 'a real detector emits more boxes than ground truth');

  // Every class is a real slice of the data, with its own GT / prediction count.
  const gtSizes = new Set();
  const predSizes = new Set();
  for (const c of M.CLASSES) {
    const gs = D.gtByClass[c.key];
    const ps = M.PREDICTIONS.filter((p) => p.cls === c.key);
    assert.ok(gs.length > 0, c.key + ' needs at least one ground-truth box');
    assert.ok(ps.length > 0, c.key + ' needs at least one model prediction');
    assert.ok(gs.every((g) => g.imageId > 0 && g.w > 0 && g.h > 0), 'valid GT boxes');
    assert.ok(ps.every((p) => p.imageId > 0 && p.score >= 0 && p.score <= 100 && p.w > 0 && p.h > 0));
    gtSizes.add(gs.length);
    predSizes.add(ps.length);
  }
  assert.ok(gtSizes.size >= 2, 'COCO classes should not be padded to an identical GT count');
  assert.ok(predSizes.size >= 2, 'real model output should not be padded to identical class counts');
  assert.equal(new Set(M.PREDICTIONS.map((p) => p.id)).size, M.PREDICTIONS.length);

  const active = M.PREDICTIONS.filter((p) => p.active);
  assert.equal(active.length, 1);
  assert.equal(active[0].id, D.activeId);
  assert.equal(active[0].cls, D.activeClass);
  assert.equal(active[0].imageId, D.activeImage.id);
  assert.equal(typeof D.activeImage.width, 'number');
  assert.equal(typeof D.activeImage.height, 'number');
  assert.ok(D.activeImage.width > 0 && D.activeImage.height > 0);
  assert.ok(D.activeImage.gtCandidates.length >= 1);
  assert.equal(typeof M.PRED_DEFAULT.x, 'number');
  assert.equal(typeof M.GT_DEFAULT.x, 'number');
});

test('exports the five geometry presets derived from the active real GT', () => {
  assert.deepEqual(M.PRESETS.map((p) => p.id), ['perfect', 'slight', 'large', 'small', 'missed']);
  assert.deepEqual(M.PRESETS.map((p) => p.label), ['完美重合', '差一点', '框太大', '框太小', '擦肩而过']);
  assert.deepEqual(M.PRESETS.find((p) => p.id === 'perfect').pred, M.GT_DEFAULT);
  assert.deepEqual(M.PRESETS.find((p) => p.id === 'slight').pred, M.PRED_DEFAULT);
  for (const p of M.PRESETS) {
    for (const k of ['x', 'y', 'w', 'h']) {
      assert.ok(Number.isFinite(p.pred[k]) && p.pred[k] >= 0 && p.pred[k] <= 100, p.id + '.' + k + ' on canvas');
    }
  }
  for (const fn of ['computeOverlap', 'evaluate', 'clamp', 'createEngine']) {
    assert.equal(typeof M[fn], 'function', fn + ' should be exported');
  }
});

test('computeOverlap returns the full area ledger for a hand-worked pair', () => {
  const o = M.computeOverlap({ x: 20, y: 20, w: 40, h: 40 }, { x: 24, y: 28, w: 40, h: 40 });
  assert.equal(o.gtArea, 1600);
  assert.equal(o.predArea, 1600);
  assert.equal(o.inter, 1152);
  assert.equal(o.union, 2048);
  close(o.iou, 0.5625);
  assert.equal(o.predOnly, 448);
  assert.equal(o.gtOnly, 448);
  close(o.iouPercent, 56.25);
});

test('computeOverlap is safe for disjoint, zero-area and out-of-range boxes', () => {
  const gt = { x: 20, y: 20, w: 40, h: 40 };
  const disjoint = M.computeOverlap(gt, { x: 70, y: 70, w: 10, h: 10 });
  assert.equal(disjoint.inter, 0);
  assert.equal(disjoint.iou, 0);
  assert.equal(disjoint.union, 1700);
  assert.equal(disjoint.predOnly, 100);
  assert.equal(disjoint.gtOnly, 1600);

  const zeroPred = M.computeOverlap(gt, { x: 20, y: 20, w: 0, h: 0 });
  assert.equal(zeroPred.iou, 0);
  assert.equal(zeroPred.union, 1600);
  const zeroBoth = M.computeOverlap({ x: 0, y: 0, w: 0, h: 0 }, { x: 0, y: 0, w: 0, h: 0 });
  assert.equal(zeroBoth.iou, 0);

  const partial = M.computeOverlap(gt, { x: 0, y: 0, w: 100, h: 100 });
  close(partial.iou, 0.16);
  assert.equal(partial.inter, 1600);
  assert.equal(partial.union, 10000);
});

test('createEngine: all-point VOC envelope, greedy one-to-one matching and active-box cascade', () => {
  const g1 = { id: 11, imageId: 1, x: 0, y: 0, w: 10, h: 10 };
  const g2 = { id: 12, imageId: 1, x: 20, y: 0, w: 10, h: 10 };
  const fixture = {
    dataset: { name: 'unit fixture' },
    classes: [{ key: 'thing', label: '物', en: 'thing', short: '物' }],
    gtByClass: { thing: [g1, g2] },
    predictions: [
      { id: 1, cls: 'thing', score: 90, imageId: 1, x: 0, y: 0, w: 10, h: 10 },
      { id: 2, cls: 'thing', score: 80, imageId: 1, x: 0, y: 0, w: 10, h: 10 },
      { id: 3, cls: 'thing', score: 70, imageId: 1, x: 20, y: 0, w: 10, h: 10, active: true }
    ],
    activeId: 3,
    activeGt: { x: 20, y: 0, w: 10, h: 10 },
    activePred: { x: 20, y: 0, w: 10, h: 10 },
    activeImage: { id: 1, gtCandidates: [{ id: 11, x: 0, y: 0, w: 10, h: 10 }, { id: 12, x: 20, y: 0, w: 10, h: 10 }] }
  };
  const F = M.createEngine(fixture);

  let res = F.evaluate({ conf: 70 });
  let a = res.activeClassResult;
  assert.equal(a.gtCount, 2);
  assert.equal(a.tp, 2);
  assert.equal(a.fp, 1);
  assert.equal(a.fn, 0);
  assert.deepEqual(a.raw.map((p) => [p.recall, p.tp, p.fp]), [[0.5, 1, 0], [0.5, 1, 1], [1, 2, 1]]);
  assert.ok(a.curve.every((p) => p.precision >= 0 && p.precision <= 1));
  assert.ok(a.curve.every((p, i) => i === 0 || p.recall > a.curve[i - 1].recall));
  // Envelope: P=1 up to R=.5, then P=2/3 from R=.5 to R=1 -> 5/6.
  close(a.ap, 5 / 6, 'fixture AP', 1e-12);
  close(res.map, a.ap);

  // Keep only the top two sorted detections: the second copy of GT1 is a FP.
  let kept = F.evaluate({ conf: 85 });
  assert.equal(kept.activeClassResult.tp, 1);
  assert.equal(kept.activeClassResult.fp, 0);
  assert.equal(kept.activeClassResult.kept, 1);
  close(kept.map, 5 / 6, 'AP does not depend on confidence');

  // Move the active prediction down so its IoU with GT2 is 50/150 = 1/3.
  let moved = F.evaluate({ pred: { x: 20, y: 5, w: 10, h: 10 }, conf: 70 });
  let m = moved.activeClassResult;
  assert.equal(m.tp, 1);
  assert.equal(m.fp, 2);
  assert.equal(m.fn, 1);
  assert.equal(m.recall, 0.5);
  assert.equal(m.precision, 1 / 3);
  close(m.ap, 0.5, 'missed active box lowers AP to the remaining hit envelope');
  close(moved.map, 0.5);
  assert.deepEqual(m.predictions.filter((p) => p.hit).map((p) => p.id), [1]);
});

test('default evaluation uses the real active row and consistent counts', () => {
  const res = M.evaluate({});
  const a = res.activeClassResult;
  assert.equal(res.tau, 0.5);
  assert.equal(res.conf, 65);
  assert.equal(res.active.id, D.activeId);
  assert.equal(res.activeClass, D.activeClass);
  assert.equal(a.key, D.activeClass);
  close(res.overlap.iou, M.computeOverlap(res.gt, res.pred).iou);
  assert.equal(res.active.hit, res.overlap.iou + 1e-9 >= res.tau);
  assert.equal(res.active.adopted, res.active.score >= res.conf);
  assert.equal(a.predictions.filter((p) => p.active).length, 1);
  for (const c of res.classes) {
    assert.equal(c.tp + c.fp, c.kept);
    assert.equal(c.tp + c.fn, c.gtCount);
    assert.equal(c.predictions.length, M.PREDICTIONS.filter((p) => p.cls === c.key).length);
    assert.equal(c.tp, c.predictions.filter((p) => p.hit && p.adopted).length);
    assert.equal(c.fp, c.predictions.filter((p) => !p.hit && p.adopted).length);
    assert.equal(c.fn, c.gtCount - c.tp);
    assert.ok(c.tp <= c.gtCount, 'one-to-one matching: hits never exceed available GT');
    assert.ok(c.ap >= 0 && c.ap <= 1);
    assert.ok(c.curve.length >= 1 && c.curve[0].recall === 0);
  }
  const mean = res.classes.reduce((s, c) => s + c.ap, 0) / res.classes.length;
  close(res.map, mean);
});

test('confidence gate moves the working point but never AP or mAP', () => {
  const base = M.evaluate({ conf: 65 });
  for (const conf of [0, 20, 50, 65, 85, 100]) {
    const res = M.evaluate({ conf });
    res.classes.forEach((c, i) => {
      close(c.ap, base.classes[i].ap, 'AP class ' + c.key + ' at c=' + conf);
      assert.equal(c.predictions.filter((p) => p.hit).length, base.classes[i].predictions.filter((p) => p.hit).length);
      assert.equal(c.kept, c.predictions.filter((p) => p.score >= conf).length);
    });
    close(res.map, base.map, 'mAP at c=' + conf);
  }
  const all = M.evaluate({ conf: 0 });
  assert.equal(all.classes.reduce((s, c) => s + c.kept, 0), M.PREDICTIONS.length);
  assert.ok(all.classes.every((c) => c.kept === c.predictions.length));
  const none = M.evaluate({ conf: 100 });
  assert.ok(none.classes.every((c) => c.kept === 0 && c.tp === 0 && c.fp === 0 && c.fn === c.gtCount));
});

test('every tau keeps AP/mAP bounded, PR monotone in recall, and matching one-to-one', () => {
  for (const tau of [0.3, 0.35, 0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9]) {
    const res = M.evaluate({ tau, conf: 65 });
    close(res.tau, tau);
    let mean = 0;
    for (const c of res.classes) {
      assert.ok(c.ap >= 0 && c.ap <= 1, 'AP bounds at tau=' + tau);
      assert.ok(c.precision >= 0 && c.precision <= 1);
      assert.ok(c.recall >= 0 && c.recall <= 1);
      assert.equal(c.tp + c.fn, c.gtCount);
      const hits = c.predictions.filter((p) => p.hit);
      assert.ok(hits.length <= c.gtCount, 'hits <= GT at tau=' + tau + ' class=' + c.key);
      assert.ok(hits.every((p) => p.iou + 1e-9 >= tau), 'hit requires IoU >= tau');
      for (let i = 1; i < c.curve.length; i += 1) {
        assert.ok(c.curve[i].recall > c.curve[i - 1].recall, 'curve recall strictly increases');
        assert.ok(c.curve[i].precision <= c.curve[i - 1].precision + 1e-12, 'all-point envelope never rises to the right');
      }
      mean += c.ap;
    }
    close(res.map, mean / res.classes.length);
  }
});

test('the active box geometry drives IoU and can cascade into AP and mAP', () => {
  const res = M.evaluate({ tau: 0.5, conf: 65 });
  const a = res.activeClassResult;
  const activeRow = a.predictions.find((p) => p.active);
  const low = M.PRESETS.find((p) => p.id === 'missed').pred;
  const lo = M.evaluate({ pred: low, tau: 0.5, conf: 65 });
  assert.ok(lo.overlap.iou < 0.5);
  assert.equal(lo.active.hit, false);
  assert.equal(lo.activeClassResult.predictions.find((p) => p.active).hit, false);
  assert.equal(lo.activeClassResult.predictions.find((p) => p.active).iou, lo.overlap.iou);
  // Other classes' AP values are unchanged by the active class's geometry.
  res.classes.forEach((c, i) => {
    if (c.key !== res.activeClass) close(lo.classes[i].ap, c.ap, 'unrelated class AP changes');
  });
  // Active class AP cannot increase when its active row turns from hit to miss.
  assert.ok(lo.activeClassResult.ap <= a.ap + 1e-12);
  assert.ok(lo.map <= res.map + 1e-12);
  // The same box geometry passed explicitly equals the default state.
  const explicit = M.evaluate({ pred: M.PRED_DEFAULT, tau: 0.5, conf: 65 });
  close(explicit.overlap.iou, res.overlap.iou);
  close(explicit.map, res.map);
  assert.equal(activeRow.iou, res.overlap.iou);
});

test('evaluate normalizes tau and conf to their slider ranges and defaults', () => {
  assert.equal(M.evaluate({ tau: 0.1, conf: -50 }).tau, 0.3);
  assert.equal(M.evaluate({ tau: 0.1, conf: -50 }).conf, 0);
  assert.equal(M.evaluate({ tau: 0.99, conf: 150 }).tau, 0.9);
  assert.equal(M.evaluate({ tau: 0.99, conf: 150 }).conf, 100);
  assert.equal(M.evaluate({ tau: null, conf: '' }).tau, 0.5);
  assert.equal(M.evaluate({ tau: null, conf: '' }).conf, 65);
  const fallback = M.evaluate({ pred: { x: 'oops', y: null, w: undefined, h: NaN } });
  assert.deepEqual(fallback.pred, M.PRED_DEFAULT);
});
