'use strict';

/* Data-contract tests for the frozen real COCO val2017 slice
   (assets/metrics-data.js). Run: node --test tests/real_data.test.cjs

   These tests pin the build output itself: how many images / GT / predictions
   were frozen, which eight classes and in which order, the 0-100 score scale,
   and the teaching case (active detection) that the page opens with. They do
   not recompute AP - tests/metrics.test.cjs covers the engine. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../assets/metrics-data.js');

const EXPECTED_CLASSES = [
  ['person', 'person', '人', '人'],
  ['car', 'car', '汽车', '车'],
  ['chair', 'chair', '椅子', '椅'],
  ['bottle', 'bottle', '瓶子', '瓶'],
  ['book', 'book', '书', '书'],
  ['cup', 'cup', '杯子', '杯'],
  ['dining_table', 'dining table', '餐桌', '桌'],
  ['bowl', 'bowl', '碗', '碗'],
];

// Authoritative counts, recountable from instances_val2017.json with
// iscrowd == 0 on the first 500 image_ids (see research/coco/manifest.json).
const GT_BY_CLASS = {
  person: 1069,
  car: 167,
  chair: 197,
  bottle: 116,
  book: 109,
  cup: 108,
  dining_table: 82,
  bowl: 60,
};
const GT_TOTAL = 1908;
const PRED_TOTAL = 7915;
const PRED_BY_CLASS = {
  person: 3233,
  car: 731,
  chair: 1142,
  bottle: 579,
  book: 805,
  cup: 430,
  dining_table: 606,
  bowl: 389,
};

function iou(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

test('dataset card: real COCO val2017 provenance, 500 images, 8 classes', () => {
  const ds = D.dataset;
  assert.match(ds.name, /COCO val2017/);
  assert.match(ds.title, /COCO val2017/);
  assert.match(ds.sourceUrl, /^https?:\/\/cocodataset\.org/);
  assert.match(ds.annotationUrl, /instances_trainval2017\.zip|annotations_trainval2017\.zip/);
  assert.match(ds.sliceRule, /val2017/);
  assert.match(ds.sliceRule, /500/);
  assert.equal(ds.fullImages, 5000);
  assert.equal(ds.fullAnnotations, 36781);
  assert.equal(ds.fullClasses, 80);
  assert.equal(ds.imageCount, 500);
  assert.equal(ds.classCount, 8);
  assert.equal(ds.gtCount, GT_TOTAL);
  assert.equal(ds.predictionCount, PRED_TOTAL);
  assert.match(ds.annotationSha256, /^[0-9a-f]{64}$/);
  assert.match(ds.weightsSha256, /^[0-9a-f]{64}$/);
  assert.equal(ds.model, 'Faster R-CNN ResNet-50 FPN v2 (torchvision)');
  assert.equal(ds.weights, 'FasterRCNN_ResNet50_FPN_V2_Weights.DEFAULT');
  assert.equal(ds.generatedAt, '2026-12-23');
});

test('classes: exactly the eight display keys, in display order, with zh labels', () => {
  assert.equal(D.classes.length, 8);
  assert.deepEqual(
    D.classes.map((c) => [c.key, c.en, c.label, c.short]),
    EXPECTED_CLASSES
  );
});

test('GT: 1908 iscrowd==0 boxes, every class non-empty, unique ids, pixel boxes', () => {
  assert.deepEqual(Object.keys(D.gtByClass).sort(), EXPECTED_CLASSES.map((c) => c[0]).sort());
  const ids = new Set();
  let total = 0;
  for (const [key, rows] of Object.entries(D.gtByClass)) {
    assert.ok(Array.isArray(rows) && rows.length > 0, key + ' has no GT');
    assert.equal(rows.length, GT_BY_CLASS[key], key + ' GT count');
    for (const g of rows) {
      assert.ok(Number.isInteger(g.id) && g.id > 0, key + ' gt id');
      assert.ok(!ids.has(g.id), 'duplicate GT id ' + g.id);
      ids.add(g.id);
      assert.ok(g.w > 0 && g.h > 0, key + ' gt box ' + g.id);
      assert.ok(g.x >= 0 && g.y >= 0, key + ' gt origin ' + g.id);
      assert.ok(Number.isFinite(g.imageId), key + ' gt imageId');
      assert.equal(g.cls, undefined, 'GT rows carry no cls field, keyed by class');
    }
    total += rows.length;
  }
  assert.equal(total, GT_TOTAL);
  assert.equal(ids.size, GT_TOTAL);
});

test('predictions: 7915 real detections, unique ids, known cls, score on 0-100 scale', () => {
  assert.equal(D.predictions.length, PRED_TOTAL);
  const known = new Set(EXPECTED_CLASSES.map((c) => c[0]));
  const ids = new Set();
  const perClass = {};
  for (const p of D.predictions) {
    assert.ok(Number.isInteger(p.id) && p.id > 0, 'pred id ' + p.id);
    assert.ok(!ids.has(p.id), 'duplicate prediction id ' + p.id);
    ids.add(p.id);
    assert.ok(known.has(p.cls), 'unknown prediction class ' + p.cls);
    assert.ok(Number.isFinite(p.score) && p.score >= 0 && p.score <= 100, 'score ' + p.id);
    assert.ok(p.w > 0 && p.h > 0, 'pred box ' + p.id);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), 'pred origin ' + p.id);
    assert.ok(Number.isInteger(p.imageId), 'pred imageId ' + p.id);
    perClass[p.cls] = (perClass[p.cls] || 0) + 1;
  }
  assert.equal(ids.size, PRED_TOTAL);
  assert.deepEqual(perClass, PRED_BY_CLASS);
});

test('predictions are raw model output: no score below the 0.05 threshold, none above 100', () => {
  const min = Math.min(...D.predictions.map((p) => p.score));
  const max = Math.max(...D.predictions.map((p) => p.score));
  // torchvision keeps detections from score 0.05; the stored scale is x100.
  assert.ok(min >= 5.0, 'min score ' + min + ' below raw threshold');
  assert.ok(max > 99.0, 'max score ' + max + ' looks clamped');
  assert.equal(D.predictions.filter((p) => p.score === 100).length, 0);
});

test('active: exactly one active prediction, matching activeId/activePredId', () => {
  const active = D.predictions.filter((p) => p.active === true);
  assert.equal(active.length, 1);
  assert.equal(D.activeId, active[0].id);
  assert.equal(D.activePredId, active[0].id);
  assert.ok(D.activeGtId > 0);
  assert.ok(Number.isFinite(D.activePredRaw.score));
  assert.equal(Math.round(D.activePredRaw.score * 10000) / 100, active[0].score);
});

test('active case: GT/pred mapped to one 0-100 canvas by the same single scale', () => {
  const view = D.activeView;
  assert.ok(view.scale > 0);
  assert.ok(Number.isFinite(view.offsetX) && Number.isFinite(view.offsetY));

  // activePred is the raw prediction through the shared transform.
  const raw = D.activePredRaw;
  const expected = {
    x: view.offsetX + raw.x * view.scale,
    y: view.offsetY + raw.y * view.scale,
    w: raw.w * view.scale,
    h: raw.h * view.scale,
  };
  for (const k of ['x', 'y', 'w', 'h']) {
    assert.ok(Math.abs(D.activePred[k] - expected[k]) < 0.02, 'activePred.' + k + ' mapping');
  }

  // Both boxes live inside the 100x100 canvas and keep their aspect ratio.
  for (const [name, box] of [['activeGt', D.activeGt], ['activePred', D.activePred]]) {
    assert.ok(box.w > 0 && box.h > 0, name + ' positive');
    assert.ok(box.x >= 0 && box.y >= 0, name + ' origin');
    assert.ok(box.x + box.w <= 100.001 && box.y + box.h <= 100.001, name + ' inside canvas');
  }

  // The teaching case must be a visible true positive at tau = 0.5, not a near
  // duplicate of the GT (IoU 1 would teach nothing) and not an obvious miss.
  const canvas = iou(D.activeGt, D.activePred);
  const pixels = iou(
    { x: D.activeGtRaw.x, y: D.activeGtRaw.y, w: D.activeGtRaw.w, h: D.activeGtRaw.h },
    raw
  );
  assert.ok(canvas >= 0.55 && canvas <= 0.75, 'canvas IoU ' + canvas);
  assert.ok(Math.abs(canvas - pixels) < 0.01, 'canvas keeps pixel IoU: ' + canvas + ' vs ' + pixels);
  assert.ok(D.activePredRaw.score >= 0.95, 'active detection should be high confidence');
});

test('active image: metadata, real gtCandidates covering activeGtId, no stray ids', () => {
  const img = D.activeImage;
  assert.ok(Number.isInteger(img.id) && img.id > 0);
  assert.match(img.fileName, /^\d{12}\.jpg$/);
  assert.ok(img.width > 0 && img.height > 0);
  assert.match(img.cocoUrl, /images\.cocodataset\.org\/val2017\//);
  assert.ok(fs.existsSync(path.join(__dirname, '..', img.photo)), 'active photo file exists');
  assert.ok(fs.statSync(path.join(__dirname, '..', img.photo)).size > 1000);

  // Every active-class GT in the image is a candidate, all normalized the same way.
  const all = D.gtByClass[D.predictions.find((p) => p.active).cls].filter(
    (g) => g.imageId === img.id
  );
  assert.equal(img.gtCandidates.length, all.length);
  assert.deepEqual(
    img.gtCandidates.map((c) => c.id).sort((a, b) => a - b),
    all.map((g) => g.id).sort((a, b) => a - b)
  );
  const chosen = img.gtCandidates.find((c) => c.id === D.activeGtId);
  assert.ok(chosen, 'activeGtId is among the candidates');
  assert.deepEqual(chosen, {
    id: D.activeGtId,
    x: D.activeGt.x,
    y: D.activeGt.y,
    w: D.activeGt.w,
    h: D.activeGt.h,
  });

  // The active GT belongs to the slice and the active image.
  const activeGtRows = D.gtByClass[D.predictions.find((p) => p.active).cls];
  assert.ok(activeGtRows.some((g) => g.id === D.activeGtId && g.imageId === img.id));

  // The normalized GT equals the raw bbox through the same transform.
  const rawGt = activeGtRows.find((g) => g.id === D.activeGtId);
  for (const k of ['x', 'y', 'w', 'h']) {
    const scale = D.activeView.scale;
    const offset = k === 'x' ? D.activeView.offsetX : k === 'y' ? D.activeView.offsetY : 0;
    assert.ok(Math.abs(D.activeGt[k] - (offset + rawGt[k] * scale)) < 0.02, 'activeGt.' + k);
  }
});

test('artifact is browser+Node UMD, not an ES module', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'assets', 'metrics-data.js'), 'utf8');
  assert.match(src, /root\.CVMetricsData = D/);
  assert.match(src, /module\.exports = D/);
  assert.equal(/^\s*export\s/m.test(src), false, 'no ESM export statement');
  assert.ok(src.length > 500 * 1024, 'artifact carries the frozen slice');
});
