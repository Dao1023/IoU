'use strict';

/* Unit tests for the pure metric derivation engine (assets/metrics.js).
   Run: node --test tests/metrics.test.cjs */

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

test('exports the class table, prediction ledger, presets and helpers', () => {
  assert.deepEqual(M.CLASSES.map((c) => c.key), ['cat', 'dog', 'car', 'person']);
  for (const c of M.CLASSES) {
    assert.ok(c.label && c.en && c.short, 'class ' + c.key + ' needs label/en/short');
  }

  assert.equal(M.PREDICTIONS.length, 17);
  const counts = M.PREDICTIONS.reduce((acc, p) => {
    acc[p.cls] = (acc[p.cls] || 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(counts, { cat: 5, dog: 4, car: 4, person: 4 });
  assert.equal(new Set(M.PREDICTIONS.map((p) => p.id)).size, 17);

  const active = M.PREDICTIONS.filter((p) => p.active);
  assert.equal(active.length, 1);
  assert.equal(active[0].id, 3);
  assert.equal(active[0].cls, 'cat');
  assert.equal(active[0].score, 84);

  assert.deepEqual(M.GT_DEFAULT, { x: 20, y: 20, w: 40, h: 40 });
  assert.deepEqual(M.PRED_DEFAULT, { x: 24, y: 28, w: 40, h: 40 });
  assert.equal(M.GT_COUNT, 12);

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

test('evaluate() defaults to the active cat prediction and the initial working point', () => {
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
  assert.equal(cat.gtCount, 3);

  assert.deepEqual(cat.predictions.map((p) => p.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(cat.predictions.map((p) => p.hit), [true, false, true, true, false]);
  assert.deepEqual(cat.predictions.map((p) => p.adopted), [true, true, true, true, false]);
  assert.deepEqual(cat.predictions.map((p) => p.active), [false, false, true, false, false]);
  assert.deepEqual(cat.predictions.map((p) => p.score), [96, 88, 84, 73, 58]);

  assert.deepEqual([cat.tp, cat.fp, cat.fn, cat.kept], [3, 1, 0, 4]);
  close(cat.precision, 0.75);
  close(cat.recall, 1);
  close(cat.f1, 6 / 7);
  assert.deepEqual(cat.workingPoint, {
    recall: 1,
    precision: 0.75,
    f1: 6 / 7,
    tp: 3,
    fp: 1,
    fn: 0,
    kept: 4,
    conf: 65
  });
});

test('hit flags follow iou >= tau for every class at tau=.5', () => {
  const r = M.evaluate();
  const byKey = Object.fromEntries(r.classes.map((c) => [c.key, c]));
  assert.deepEqual(byKey.cat.predictions.map((p) => p.hit), [true, false, true, true, false]);
  assert.deepEqual(byKey.dog.predictions.map((p) => p.hit), [false, true, true, true]);
  assert.deepEqual(byKey.car.predictions.map((p) => p.hit), [true, true, false, true]);
  assert.deepEqual(byKey.person.predictions.map((p) => p.hit), [true, false, true, false]);
});

test('AP is the all-point interpolated envelope, hand-computed', () => {
  const r = M.evaluate();
  const cat = r.activeClassResult;

  assert.deepEqual(cat.raw.map((p) => [p.tp, p.fp]), [[1, 0], [1, 1], [2, 1], [3, 1], [3, 2]]);
  close(cat.raw[2].recall, 2 / 3);
  close(cat.raw[2].precision, 2 / 3);

  assert.deepEqual(cat.curve, [
    { recall: 0, precision: 1 },
    { recall: 1 / 3, precision: 1 },
    { recall: 2 / 3, precision: 0.75 },
    { recall: 1, precision: 0.75 }
  ]);

  let area = 0;
  for (let i = 1; i < cat.curve.length; i += 1) {
    area += (cat.curve[i].recall - cat.curve[i - 1].recall) * cat.curve[i].precision;
  }
  close(area, 5 / 6);
  close(cat.ap, 5 / 6);

  const [dog, car, person] = r.classes.slice(1);
  close(dog.ap, 3 / 4);
  close(car.ap, 11 / 12);
  close(person.ap, 5 / 9);
  close(r.map, 55 / 72);
  close(r.map, r.classes.reduce((s, c) => s + c.ap, 0) / 4);
});

test('the tau boundary is inclusive (>=) with a floating-point tolerance', () => {
  const pred = { x: 28, y: 20, w: 40, h: 40 }; // 1280 / 1920 => exactly 2/3
  assert.equal(M.computeOverlap(M.GT_DEFAULT, pred).iou, 2 / 3);

  assert.equal(M.evaluate({ pred, tau: 2 / 3 }).active.hit, true);
  assert.equal(M.evaluate({ pred, tau: 2 / 3 + 1e-10 }).active.hit, true); // noise-sized overshoot still hits
  assert.equal(M.evaluate({ pred, tau: 2 / 3 + 1e-6 }).active.hit, false);
  assert.equal(M.evaluate().active.hit, true); // default .5625 is well above .5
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

  assert.equal(low.activeClassResult.kept, 5);
  close(low.activeClassResult.precision, 0.6);
  close(low.activeClassResult.recall, 1);
  close(low.activeClassResult.f1, 0.75);

  assert.equal(high.activeClassResult.kept, 0);
  assert.equal(high.activeClassResult.tp, 0);
  assert.equal(high.activeClassResult.fn, 3);
  assert.equal(high.activeClassResult.precision, 0);
  assert.equal(high.activeClassResult.recall, 0);
  assert.equal(high.activeClassResult.f1, 0);

  // c is inclusive: at 65 the active class keeps scores 96, 88, 84, 73
  assert.deepEqual(
    base.activeClassResult.predictions.filter((p) => p.adopted).map((p) => p.score),
    [96, 88, 84, 73]
  );
  assert.equal(base.activeClassResult.workingPoint.conf, 65);
});

test('moving the active prediction below tau cascades through counts, AP and mAP', () => {
  const missed = M.PRESETS.find((p) => p.id === 'missed').pred;
  const r = M.evaluate({ pred: missed, tau: 0.5 });

  assert.ok(r.overlap.iou < 0.5);
  assert.equal(r.active.hit, false);
  assert.equal(r.active.adopted, true);

  const cat = r.activeClassResult;
  assert.deepEqual([cat.tp, cat.fp, cat.fn, cat.kept], [2, 2, 1, 4]);
  close(cat.precision, 0.5);
  close(cat.recall, 2 / 3);
  close(cat.f1, 4 / 7);
  close(cat.ap, 0.5);
  close(r.map, 49 / 72);
  close(r.classes[1].ap, 3 / 4);
  close(r.classes[2].ap, 11 / 12);
  close(r.classes[3].ap, 5 / 9);
});

test('AP stops at the class maximum recall when it is below 1', () => {
  const at75 = M.evaluate({ tau: 0.75 });
  const dog = at75.classes.find((c) => c.key === 'dog');
  assert.deepEqual(dog.predictions.map((p) => p.hit), [false, true, false, false]);
  close(dog.curve[dog.curve.length - 1].recall, 1 / 3);
  close(dog.ap, 1 / 6);

  const person = M.evaluate().classes.find((c) => c.key === 'person');
  close(person.curve[person.curve.length - 1].recall, 2 / 3);
  close(person.ap, 5 / 9);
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

test('caps per-class matches at the three GT slots when tau is low', () => {
  const r = M.evaluate({ tau: 0.30 });
  const byKey = Object.fromEntries(r.classes.map((c) => [c.key, c]));

  assert.deepEqual(byKey.cat.predictions.map((p) => p.hit), [true, true, true, false, false]);
  assert.deepEqual(byKey.dog.predictions.map((p) => p.hit), [true, true, true, false]);
  assert.deepEqual(byKey.car.predictions.map((p) => p.hit), [true, true, true, false]);
  assert.deepEqual(byKey.person.predictions.map((p) => p.hit), [true, true, true, false]);

  for (const c of r.classes) {
    assert.equal(c.tp, 3);
    assert.equal(c.fn, 0);
    assert.equal(c.predictions.filter((p) => p.hit).length, 3);
    close(c.ap, 1);
  }
  close(r.map, 1);

  const cat = r.activeClassResult;
  assert.deepEqual([cat.tp, cat.fp, cat.fn, cat.kept], [3, 1, 0, 4]);
  close(cat.precision, 0.75);
  close(cat.recall, 1);
  close(cat.f1, 6 / 7);
});

test('tau .43 and .44 use the capped hits consistently for AP and working points', () => {
  const at43 = M.evaluate({ tau: 0.43 });
  const c43 = Object.fromEntries(at43.classes.map((c) => [c.key, c]));
  assert.deepEqual(c43.cat.predictions.map((p) => p.hit), [true, false, true, true, false]);
  assert.deepEqual(c43.dog.predictions.map((p) => p.hit), [true, true, true, false]);
  assert.deepEqual(c43.car.predictions.map((p) => p.hit), [true, true, true, false]);
  assert.deepEqual(c43.person.predictions.map((p) => p.hit), [true, false, true, false]);
  close(c43.cat.ap, 5 / 6);
  close(c43.dog.ap, 1);
  close(c43.car.ap, 1);
  close(c43.person.ap, 5 / 9);
  close(at43.map, 61 / 72);

  const at44 = M.evaluate({ tau: 0.44 });
  const c44 = Object.fromEntries(at44.classes.map((c) => [c.key, c]));
  assert.deepEqual(c44.cat.predictions.map((p) => p.hit), [true, false, true, true, false]);
  assert.deepEqual(c44.dog.predictions.map((p) => p.hit), [false, true, true, true]);
  assert.deepEqual(c44.car.predictions.map((p) => p.hit), [true, true, true, false]);
  assert.deepEqual(c44.person.predictions.map((p) => p.hit), [true, false, true, false]);
  close(c44.cat.ap, 5 / 6);
  close(c44.dog.ap, 3 / 4);
  close(c44.car.ap, 1);
  close(c44.person.ap, 5 / 9);
  close(at44.map, 113 / 144);

  for (const res of [at43, at44]) {
    for (const c of res.classes) {
      const hits = c.predictions.filter((p) => p.hit).length;
      assert.ok(hits <= 3);
      assert.equal(c.raw[c.raw.length - 1].tp, hits);
      assert.equal(c.tp, c.predictions.filter((p) => p.hit && p.adopted).length);
      assert.equal(c.fp, c.predictions.filter((p) => !p.hit && p.adopted).length);
      assert.equal(c.fn, 3 - c.tp);
    }
  }

  const at8 = M.evaluate({ tau: 0.8 });
  close(at8.classes[0].ap, 1 / 3);
  close(at8.classes[1].ap, 1 / 6);
  close(at8.classes[2].ap, 1 / 6);
  close(at8.classes[3].ap, 0);
  close(at8.map, 1 / 6);
});

test('capped matching keeps every metric bounded across the tau/conf sweep', () => {
  let cases = 0;
  for (let ti = 30; ti <= 90; ti += 1) {
    const tau = ti / 100;
    for (const conf of [0, 50, 65, 85]) {
      const r = M.evaluate({ tau, conf });
      cases += 1;
      assert.ok(Number.isFinite(r.map) && r.map >= 0 && r.map <= 1, 'mAP at tau ' + tau + ', conf ' + conf);

      for (const c of r.classes) {
        assert.ok(Number.isInteger(c.tp) && c.tp >= 0 && c.tp <= 3, c.key + ' TP bounds');
        assert.ok(Number.isInteger(c.fp) && c.fp >= 0, c.key + ' FP bounds');
        assert.ok(Number.isInteger(c.fn) && c.fn >= 0, c.key + ' FN bounds');
        assert.ok(c.kept >= 0 && c.kept === c.tp + c.fp, c.key + ' kept');
        assert.equal(c.tp + c.fn, 3, c.key + ' GT conservation');
        for (const [name, value] of Object.entries({
          precision: c.precision,
          recall: c.recall,
          f1: c.f1,
          ap: c.ap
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
        assert.ok(hits <= 3, c.key + ' hit count capped');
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
    }
  }
  assert.equal(cases, 61 * 4);
});
