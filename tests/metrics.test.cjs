'use strict';

/* Unit tests for the pure metric derivation engine (assets/metrics.js).
   Run: node --test tests/metrics.test.cjs

   The teaching dataset is frozen: four classes x 48 predictions = 192 rows,
   30 GT slots per class (120 in total). These tests pin the new sample's
   arithmetic, the confidence gate's AP invariance, and GT-cap invariants. */

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../assets/metrics.js');

function close(actual, expected, msg) {
  assert.equal(typeof actual, 'number', (msg || 'value') + ': expected a number, got ' + actual);
  assert.ok(Number.isFinite(actual), (msg || 'value') + ': expected a finite number, got ' + actual);
  assert.ok(
    Math.abs(actual - expected) <= 1e-9,
    (msg || 'value') + ': expected ' + expected + ', got ' + actual
  );
}

test('exports the four-class table, 192-prediction ledger, presets and helpers', () => {
  assert.deepEqual(M.CLASSES.map((c) => c.key), ['cat', 'dog', 'car', 'person']);
  for (const c of M.CLASSES) {
    assert.ok(c.label && c.en && c.short, 'class ' + c.key + ' needs label/en/short');
  }

  assert.equal(M.PREDICTIONS.length, 192);
  const counts = M.PREDICTIONS.reduce((acc, p) => {
    acc[p.cls] = (acc[p.cls] || 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(counts, { cat: 48, dog: 48, car: 48, person: 48 });
  assert.equal(new Set(M.PREDICTIONS.map((p) => p.id)).size, 192);
  assert.equal(Math.min(...M.PREDICTIONS.map((p) => p.id)), 1);
  assert.equal(Math.max(...M.PREDICTIONS.map((p) => p.id)), 192);

  const active = M.PREDICTIONS.filter((p) => p.active);
  assert.equal(active.length, 1);
  assert.equal(active[0].id, 3);
  assert.equal(active[0].cls, 'cat');
  assert.equal(active[0].score, 84);
  assert.equal(active[0].iou, null, 'the one active row is measured live, not stored');

  assert.deepEqual(M.GT_DEFAULT, { x: 20, y: 20, w: 40, h: 40 });
  assert.deepEqual(M.PRED_DEFAULT, { x: 24, y: 28, w: 40, h: 40 });
  assert.equal(M.GT_COUNT, 120);
  assert.equal(M.GT_PER_CLASS, 30);

  assert.deepEqual(M.PRESETS.map((p) => p.id), ['perfect', 'slight', 'large', 'small', 'missed']);
  assert.deepEqual(M.PRESETS.map((p) => p.label), ['完美重合', '差一点', '框太大', '框太小', '擦肩而过']);
  assert.deepEqual(M.PRESETS.map((p) => p.pred), [
    { x: 20, y: 20, w: 40, h: 40 },
    { x: 24, y: 28, w: 40, h: 40 },
    { x: 8, y: 8, w: 64, h: 64 },
    { x: 32, y: 32, w: 16, h: 16 },
    { x: 35, y: 30, w: 40, h: 40 }
  ]);

  for (const fn of ['computeOverlap', 'evaluate', 'clamp']) {
    assert.equal(typeof M[fn], 'function', fn + ' should be exported');
  }
});

test('computeOverlap returns the full area ledger for the default geometry', () => {
  const o = M.computeOverlap(M.GT_DEFAULT, M.PRED_DEFAULT);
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
  const disjoint = M.computeOverlap(M.GT_DEFAULT, { x: 70, y: 70, w: 10, h: 10 });
  assert.equal(disjoint.inter, 0);
  assert.equal(disjoint.iou, 0);
  assert.equal(disjoint.union, 1700);
  assert.equal(disjoint.predOnly, 100);
  assert.equal(disjoint.gtOnly, 1600);

  const zeroPred = M.computeOverlap(M.GT_DEFAULT, { x: 20, y: 20, w: 0, h: 0 });
  assert.equal(zeroPred.iou, 0);
  assert.equal(zeroPred.union, 1600);
  const zeroBoth = M.computeOverlap({ x: 0, y: 0, w: 0, h: 0 }, { x: 0, y: 0, w: 0, h: 0 });
  assert.equal(zeroBoth.iou, 0);

  for (const o of [disjoint, zeroPred, zeroBoth]) {
    for (const value of Object.values(o)) {
      assert.ok(Number.isFinite(value), 'all overlap numbers must be finite');
      assert.ok(value >= 0, 'no negative areas or percentages');
    }
  }
});

test('evaluate() defaults to the live cat prediction and the honest 30-GT class scorecard', () => {
  const r = M.evaluate();
  assert.equal(r.tau, 0.5);
  assert.equal(r.conf, 65);
  assert.equal(r.activeId, 3);
  assert.equal(r.activeClass, 'cat');
  close(r.overlap.iou, 0.5625);
  close(r.active.iou, 0.5625);
  assert.equal(r.active.id, 3);
  assert.equal(r.active.score, 84);
  assert.equal(r.active.cls, 'cat');
  assert.equal(r.active.hit, true);
  assert.equal(r.active.adopted, true);

  const cat = r.activeClassResult;
  assert.strictEqual(cat, r.classes.find((c) => c.key === 'cat'));
  assert.equal(cat.gtCount, 30);
  assert.equal(cat.predictions.length, 48);
  assert.equal(cat.predictions.filter((p) => p.active).length, 1);
  assert.deepEqual(cat.predictions.find((p) => p.active), {
    id: 3, score: 84, iou: 0.5625, hit: true, adopted: true, cls: 'cat', active: true
  });

  assert.deepEqual([cat.tp, cat.fp, cat.fn, cat.kept], [15, 5, 15, 20]);
  close(cat.precision, 0.75);
  close(cat.recall, 0.5);
  close(cat.f1, 0.6);
  assert.deepEqual(cat.workingPoint, {
    recall: 0.5,
    precision: 0.75,
    f1: 0.6,
    tp: 15,
    fp: 5,
    fn: 15,
    kept: 20,
    conf: 65
  });

  const rows = r.classes.map((c) => [c.key, c.tp, c.fp, c.fn, c.kept, c.ap]);
  assert.deepEqual(rows, [
    ['cat', 15, 5, 15, 20, 0.7937877782692027],
    ['dog', 11, 10, 19, 21, 0.451453385324353],
    ['car', 16, 4, 14, 20, 0.6896583850931678],
    ['person', 10, 8, 20, 18, 0.4873056823056824]
  ]);
  close(r.map, 0.6055513077481014);
  close(r.map, r.classes.reduce((s, c) => s + c.ap, 0) / 4);
  assert.equal(r.classes.reduce((s, c) => s + c.kept, 0), 79);
  assert.equal(r.classes.reduce((s, c) => s + c.tp, 0), 52);
});

test('hit flags follow iou >= tau at .5 and respect the 30-slot cap', () => {
  const r = M.evaluate();
  const counts = r.classes.map((c) => c.predictions.filter((p) => p.hit).length);
  assert.deepEqual(counts, [30, 22, 25, 21]);
  for (const c of r.classes) {
    assert.equal(c.tp, c.predictions.filter((p) => p.hit && p.adopted).length);
    assert.equal(c.fp, c.predictions.filter((p) => !p.hit && p.adopted).length);
    assert.equal(c.fn, 30 - c.tp);
    assert.ok(counts[c.key === 'cat' ? 0 : c.key === 'dog' ? 1 : c.key === 'car' ? 2 : 3] <= 30);
  }
});

test('the tau boundary is inclusive (>=) with a floating-point tolerance', () => {
  const pred = { x: 28, y: 20, w: 40, h: 40 }; // 1280 / 1920 => exactly 2/3
  assert.equal(M.computeOverlap(M.GT_DEFAULT, pred).iou, 2 / 3);

  assert.equal(M.evaluate({ pred, tau: 2 / 3 }).active.hit, true);
  assert.equal(M.evaluate({ pred, tau: 2 / 3 + 1e-10 }).active.hit, true); // noise-sized overshoot still hits
  assert.equal(M.evaluate({ pred, tau: 2 / 3 + 1e-6 }).active.hit, false);
  assert.equal(M.evaluate().active.hit, true); // default .5625 is well above .5
});

test('AP is the all-point interpolated envelope, hand-checked against the new sample', () => {
  const r = M.evaluate();
  const cat = r.activeClassResult;

  assert.equal(cat.raw.length, 48);
  assert.deepEqual(cat.raw.slice(0, 2).map((p) => [p.id, p.tp, p.fp]), [[1, 1, 0], [2, 1, 1]]);
  assert.deepEqual(cat.raw[cat.raw.length - 1], {
    id: 48, score: 16, hit: false, tp: 30, fp: 18, recall: 1, precision: 0.625
  });

  assert.equal(cat.curve.length, 31);
  assert.deepEqual(cat.curve[0], { recall: 0, precision: 1 });
  assert.deepEqual(cat.curve[cat.curve.length - 1], { recall: 1, precision: 0.6666666666666666 });
  const atHalf = cat.curve.find((p) => Math.abs(p.recall - 0.5) < 1e-12);
  close(atHalf.precision, 0.7894736842105263);

  let area = 0;
  for (let i = 1; i < cat.curve.length; i += 1) {
    area += (cat.curve[i].recall - cat.curve[i - 1].recall) * cat.curve[i].precision;
  }
  close(area, cat.ap);
  close(cat.ap, 0.7937877782692027);

  const expected = [0.7937877782692027, 0.451453385324353, 0.6896583850931678, 0.4873056823056824];
  r.classes.forEach((c, i) => close(c.ap, expected[i], c.key + ' AP'));
  close(r.map, 0.6055513077481014);
});

test('confidence gate moves the working point but never AP or mAP', () => {
  const base = M.evaluate({ conf: 65 });
  const low = M.evaluate({ conf: 0 });
  const high = M.evaluate({ conf: 100 });

  for (const res of [low, high]) {
    assert.equal(res.map, base.map);
    for (let i = 0; i < res.classes.length; i += 1) {
      assert.equal(res.classes[i].ap, base.classes[i].ap);
    }
  }

  assert.equal(low.activeClassResult.kept, 48);
  assert.equal(low.activeClassResult.tp, 30);
  assert.equal(low.activeClassResult.fp, 18);
  assert.equal(low.activeClassResult.fn, 0);
  close(low.activeClassResult.precision, 0.625);
  close(low.activeClassResult.recall, 1);
  close(low.activeClassResult.f1, 30 / 39);

  assert.equal(high.activeClassResult.kept, 0);
  assert.equal(high.activeClassResult.tp, 0);
  assert.equal(high.activeClassResult.fn, 30);
  assert.equal(high.activeClassResult.precision, 0);
  assert.equal(high.activeClassResult.recall, 0);
  assert.equal(high.activeClassResult.f1, 0);

  // c is inclusive: at 65 the active class keeps 20 scores; the top is 99, not an old 5-row list.
  assert.equal(base.activeClassResult.kept, 20);
  assert.deepEqual(
    base.activeClassResult.predictions.filter((p) => p.adopted).map((p) => p.score).sort((a, b) => b - a),
    [99, 95, 93, 91, 90, 89, 87, 84, 82, 81, 80, 79, 77, 76, 75, 74, 73, 72, 71, 68]
  );
  assert.equal(base.activeClassResult.workingPoint.conf, 65);

  const at50 = M.evaluate({ conf: 50 });
  assert.deepEqual([at50.activeClassResult.tp, at50.activeClassResult.fp, at50.activeClassResult.fn, at50.activeClassResult.kept], [18, 7, 12, 25]);
  close(at50.activeClassResult.precision, 0.72);
  close(at50.activeClassResult.recall, 0.6);
  assert.equal(at50.classes.reduce((s, c) => s + c.kept, 0), 108);

  const at85 = M.evaluate({ conf: 85 });
  assert.deepEqual([at85.activeClassResult.tp, at85.activeClassResult.fp, at85.activeClassResult.fn, at85.activeClassResult.kept], [6, 1, 24, 7]);
  close(at85.activeClassResult.precision, 6 / 7);
  close(at85.activeClassResult.recall, 0.2);
  assert.equal(at85.classes.reduce((s, c) => s + c.kept, 0), 35);
});

test('moving the active prediction below tau cascades through counts, AP and mAP', () => {
  const missed = M.PRESETS.find((p) => p.id === 'missed').pred;
  const r = M.evaluate({ pred: missed, tau: 0.5 });

  assert.ok(r.overlap.iou < 0.5);
  assert.equal(r.active.hit, false);
  assert.equal(r.active.adopted, true);

  const cat = r.activeClassResult;
  assert.deepEqual([cat.tp, cat.fp, cat.fn, cat.kept], [14, 6, 16, 20]);
  close(cat.precision, 0.7);
  close(cat.recall, 7 / 15);
  close(cat.f1, 0.56);
  close(cat.ap, 0.7409196985998576);
  close(r.map, 0.5923342878307651);
  close(r.classes[1].ap, 0.451453385324353);
  close(r.classes[2].ap, 0.6896583850931678);
  close(r.classes[3].ap, 0.4873056823056824);
});

test('tau moves every class AP and mAP; .75 and .80 are not the old tiny-sample cliffs', () => {
  const at75 = M.evaluate({ tau: 0.75 });
  assert.equal(at75.active.hit, false);
  assert.deepEqual(at75.classes.map((c) => c.ap), [0.28834219858156035, 0.07575757575757576, 0.06794871794871794, 0.0776928610093423]);
  close(at75.map, 0.1274353383242991);

  const at80 = M.evaluate({ tau: 0.8 });
  assert.deepEqual(at80.classes.map((c) => c.ap), [0.10212765957446808, 0.028843995510662176, 0.022863247863247862, 0.06103896103896104]);
  close(at80.map, 0.05371846599683479);

  const at90 = M.evaluate({ tau: 0.9 });
  assert.deepEqual(at90.classes.map((c) => c.ap), [0.048888888888888885, 0.001587301587301587, 0, 0]);
  close(at90.map, 0.012619047619047618);
  assert.equal(at75.classes.filter((c) => c.curve[c.curve.length - 1].recall < 1).length >= 1, true);
});

test('evaluate normalizes tau and conf to their slider ranges and defaults', () => {
  assert.equal(M.evaluate().tau, 0.5);
  assert.equal(M.evaluate().conf, 65);
  assert.equal(M.evaluate({ tau: 99 }).tau, 0.9);
  assert.equal(M.evaluate({ tau: -99 }).tau, 0.3);
  assert.equal(M.evaluate({ conf: 250 }).conf, 100);
  assert.equal(M.evaluate({ conf: -50 }).conf, 0);
  assert.equal(M.evaluate({ tau: '0.5', conf: '65' }).tau, 0.5);
  assert.equal(M.evaluate({ tau: 'nonsense' }).tau, 0.5);
  assert.equal(M.evaluate({ conf: 'nonsense' }).conf, 65);
  assert.equal(M.evaluate({}).map, M.evaluate().map);
  assert.equal(typeof M.clamp, 'function');
  assert.equal(M.clamp(5, 0, 1), 1);
});

test('the 30-slot cap holds at tau .30: 30/30/30/29 hits and no perfect mAP', () => {
  const r = M.evaluate({ tau: 0.30 });
  assert.deepEqual(r.classes.map((c) => c.predictions.filter((p) => p.hit).length), [30, 30, 30, 29]);
  assert.deepEqual(r.classes.map((c) => c.tp), [20, 15, 19, 12]);
  assert.deepEqual(r.classes.map((c) => c.fp), [0, 6, 1, 6]);
  assert.deepEqual(r.classes.map((c) => c.fn), [10, 15, 11, 18]);
  assert.deepEqual(r.classes.map((c) => c.ap), [0.9655587730587731, 0.8270760233918124, 0.9606703641186399, 0.7523036976228467]);
  close(r.map, 0.876402214548018);

  const cat = r.activeClassResult;
  assert.deepEqual([cat.tp, cat.fp, cat.fn, cat.kept], [20, 0, 10, 20]);
  close(cat.precision, 1);
  close(cat.recall, 2 / 3);
  close(cat.f1, 0.8);
});

test('capped matching keeps every metric bounded across the tau/conf sweep', () => {
  let cases = 0;
  let lastMap = Infinity;
  for (let ti = 30; ti <= 90; ti += 1) {
    const tau = ti / 100;
    for (const conf of [0, 50, 65, 85]) {
      const r = M.evaluate({ tau, conf });
      cases += 1;
      assert.ok(Number.isFinite(r.map) && r.map >= 0 && r.map <= 1, 'mAP at tau ' + tau + ', conf ' + conf);

      for (const c of r.classes) {
        assert.ok(Number.isInteger(c.tp) && c.tp >= 0 && c.tp <= 30, c.key + ' TP bounds');
        assert.ok(Number.isInteger(c.fp) && c.fp >= 0, c.key + ' FP bounds');
        assert.ok(Number.isInteger(c.fn) && c.fn >= 0, c.key + ' FN bounds');
        assert.ok(c.kept >= 0 && c.kept === c.tp + c.fp, c.key + ' kept');
        assert.equal(c.tp + c.fn, 30, c.key + ' GT conservation');
        assert.equal(c.predictions.length, 48, c.key + ' prediction ledger');
        for (const [name, value] of Object.entries({
          precision: c.precision, recall: c.recall, f1: c.f1, ap: c.ap
        })) {
          assert.ok(Number.isFinite(value) && value >= 0 && value <= 1, c.key + ' ' + name + ' bounds');
        }
        assert.equal(c.workingPoint.tp, c.tp);
        assert.equal(c.workingPoint.fp, c.fp);
        assert.equal(c.workingPoint.fn, c.fn);
        assert.equal(c.workingPoint.precision, c.precision);
        assert.equal(c.workingPoint.recall, c.recall);
        assert.equal(c.workingPoint.f1, c.f1);

        const hits = c.predictions.filter((p) => p.hit).length;
        assert.ok(hits <= 30, c.key + ' hit count capped');
        assert.equal(c.raw[c.raw.length - 1].tp, hits);
        assert.equal(c.tp, c.predictions.filter((p) => p.hit && p.adopted).length);
        assert.equal(c.fp, c.predictions.filter((p) => !p.hit && p.adopted).length);

        let prevRecall = -1;
        for (const point of c.curve) {
          assert.ok(Number.isFinite(point.recall) && point.recall >= 0 && point.recall <= 1);
          assert.ok(Number.isFinite(point.precision) && point.precision >= 0 && point.precision <= 1);
          assert.ok(point.recall >= prevRecall, c.key + ' curve recall must be nondecreasing');
          prevRecall = point.recall;
        }
        let prevRawRecall = -1;
        for (const point of c.raw) {
          assert.ok(Number.isFinite(point.recall) && point.recall >= 0 && point.recall <= 1);
          assert.ok(Number.isFinite(point.precision) && point.precision >= 0 && point.precision <= 1);
          assert.ok(point.recall >= prevRawRecall, c.key + ' raw recall must be nondecreasing');
          prevRawRecall = point.recall;
        }
      }
      if (conf === 65) {
        assert.ok(r.map <= lastMap + 1e-12, 'mAP must be nonincreasing as tau rises at fixed x');
        lastMap = r.map;
      }
    }
  }
  assert.equal(cases, 61 * 4);
});
