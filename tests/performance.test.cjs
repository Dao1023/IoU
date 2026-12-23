'use strict';

/* Regression guard for the hot paths used while dragging sliders in the
   interactive board. Run: node --test tests/performance.test.cjs

   The confidence slider only moves the working point: AP, PR curves and
   matching must stay frozen while its result is derived cheaply. Timing
   assertions are deliberately generous so they catch the O(work)-per-event
   regression without making ordinary CI jitter flaky. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const M = require('../assets/metrics.js');

test('confidence drags reuse the frozen evaluation instead of recomputing AP', () => {
  const base = M.evaluate({ conf: 65 });
  const start = performance.now();
  let last;
  for (let i = 0; i < 100; i += 1) {
    last = M.evaluate({ conf: (i * 37) % 101 });
  }
  const elapsed = performance.now() - start;

  // Before the cache this loop took > 1 s on the development machine; after
  // reusing the (pred, tau) base it takes only a few milliseconds.
  assert.ok(elapsed < 350, `100 confidence evaluations took ${elapsed.toFixed(1)} ms`);
  assert.equal(last.conf, (99 * 37) % 101);
  last.classes.forEach((c, i) => {
    assert.equal(c.ap, base.classes[i].ap);
    assert.equal(c.raw.length, base.classes[i].raw.length);
    assert.equal(c.curve.length, base.classes[i].curve.length);
    assert.equal(c.predictions.filter((p) => p.hit).length,
      base.classes[i].predictions.filter((p) => p.hit).length);
    assert.equal(c.kept, c.predictions.filter((p) => p.score >= last.conf).length);
  });
  assert.equal(last.map, base.map);
});

test('cached evaluations match a fresh engine across changes to pred, tau and conf', () => {
  const engine = M.createEngine(require('../assets/metrics-data.js'));
  const states = [
    {},
    { conf: 0 },
    { conf: 100 },
    { tau: 0.3, conf: 65 },
    { tau: 0.8, conf: 50 },
    { pred: M.PRESETS.find((p) => p.id === 'missed').pred, tau: 0.5, conf: 65 },
    { pred: M.PRESETS.find((p) => p.id === 'large').pred, tau: 0.75, conf: 20 },
    { conf: 65, tau: 0.5, pred: M.PRED_DEFAULT },
  ];
  for (const state of states) {
    const actual = engine.evaluate(state);
    const expected = M.evaluate(state);
    assert.deepEqual(actual, expected, JSON.stringify(state));
  }
});

test('AP uses the all-point envelope and is not changed by confidence gating', () => {
  const a = M.evaluate({ tau: 0.3, conf: 0 });
  const b = M.evaluate({ tau: 0.3, conf: 100 });
  a.classes.forEach((c, i) => {
    assert.equal(c.ap, b.classes[i].ap);
    assert.deepEqual(c.curve, b.classes[i].curve);
    assert.deepEqual(c.raw, b.classes[i].raw);
  });
  assert.equal(a.map, b.map);
});
