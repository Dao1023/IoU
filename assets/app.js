/* =========================================================================
   指标推导台 — interactions
   One state (pred, tau, conf) drives every panel through CVMetrics.evaluate.
   Plain browser script, no modules, works from file://.
   ========================================================================= */
(function () {
  'use strict';

  var M = window.CVMetrics;
  if (!M || typeof document === 'undefined') { return; }

  var $ = function (id) { return document.getElementById(id); };
  var clamp = M.clamp;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  var DATA = M.DATASET || {};
  var ACTIVE_IMAGE = M.ACTIVE_IMAGE || {};
  var DEFAULT = {
    pred: M.PRED_DEFAULT || { x: 0, y: 0, w: 10, h: 10 },
    tau: 0.5,
    conf: 65
  };

  /* Preset boxes are derived from the real active GT by the engine. */
  var PRESET_GEOMETRY = {};
  (M.PRESETS || []).forEach(function (preset) { PRESET_GEOMETRY[preset.id] = preset.pred; });

  var state = {
    pred: { x: DEFAULT.pred.x, y: DEFAULT.pred.y, w: DEFAULT.pred.w, h: DEFAULT.pred.h },
    tau: DEFAULT.tau,
    conf: DEFAULT.conf
  };

  var lastResult = null;
  var svg = $('iouSvg');
  var predBox = $('predBox');
  var predResize = $('predResize');
  var drag = null;
  var confRows = {};
  var confResizeObserver = null;
  var confColors = null;
  var classKeptEls = {};
  var curvePaths = {};
  var prPathCache = {};
  var prAreaPathCache = null;
  var mapRows = {};
  var mapRowCache = {};
  var mapGeom = null;
  var lastVerdictRole = null;
  var pulseQueue = [];
  var pulseAnimations = typeof WeakMap === 'function' ? new WeakMap() : null;
  var pulseTintCache = {};
  var narrationTimer = null;
  var pendingNarration = null;
  var NARRATION_DELAY = 300;
  var calloutEl = document.querySelector('.drag-callout');
  var calloutDismissed = false;
  var CLASS_LABEL = {};
  var prLegendItems = {};
  M.CLASSES.forEach(function (c) { CLASS_LABEL[c.key] = c.label; });
  var lensState = { hover: null, focus: null };

  function fmt(n, digits) { return Number(n).toFixed(digits); }
  function scoreText(n) { return String(Math.round(Number(n) * 100) / 100); }
  function pct(n, digits) { return (Number(n) * 100).toFixed(digits) + '%'; }
  function sameRect(a, b) {
    return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 &&
      Math.abs(a.w - b.w) < 0.01 && Math.abs(a.h - b.h) < 0.01;
  }
  function setText(id, value, flash) {
    var el = $(id);
    if (!el) { return; }
    var changed = el.textContent !== value;
    if (!changed) { return; }
    el.textContent = value;
    if (flash && pulseQueue.indexOf(el) === -1) { pulseQueue.push(el); }
  }
  function pulseTint(stage) {
    if (pulseTintCache[stage] === undefined) {
      var panel = document.querySelector('[data-stage-panel="' + stage + '"]');
      pulseTintCache[stage] = panel
        ? getComputedStyle(panel).getPropertyValue('--pulse-tint').trim()
        : '';
    }
    return pulseTintCache[stage] || 'rgba(47, 125, 109, 0.16)';
  }
  function flushPulses() {
    if (!pulseQueue.length) { return; }
    var batch = pulseQueue.slice();
    pulseQueue.length = 0;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) { return; }
    batch.forEach(function (el) {
      if (typeof el.animate !== 'function') { return; }
      var panel = el.closest ? el.closest('[data-stage-panel]') : null;
      var stage = panel ? Number(panel.getAttribute('data-stage-panel')) || 1 : 1;
      var previous = pulseAnimations ? pulseAnimations.get(el) : null;
      if (previous) { previous.cancel(); }
      var animation = el.animate([
        { backgroundColor: 'transparent', borderRadius: '3px' },
        { backgroundColor: pulseTint(stage), borderRadius: '3px', offset: 0.28 },
        { backgroundColor: 'transparent', borderRadius: '3px' }
      ], { duration: 190, delay: (stage - 1) * 50, easing: 'ease-out' });
      if (pulseAnimations) { pulseAnimations.set(el, animation); }
    });
  }
  function dismissDragCallout() {
    if (!calloutEl || calloutDismissed) { return; }
    calloutDismissed = true;
    calloutEl.classList.add('is-dismissed');
  }
  function svgMoney(n) { return Math.round(n * 10000) / 10000; }

  /* --------------------------------------------------------- geometry */

  function syncCanvas(res) {
    var p = state.pred;
    var gt = res.gt;
    var inter = res.overlap;
    var ac = res.activeClassResult;
    var photo = $('activePhoto');

    if (photo && ACTIVE_IMAGE.width && ACTIVE_IMAGE.height) {
      var ps = 100 / Math.max(ACTIVE_IMAGE.width, ACTIVE_IMAGE.height);
      var pw = ACTIVE_IMAGE.width * ps;
      var ph = ACTIVE_IMAGE.height * ps;
      photo.setAttribute('x', ((100 - pw) / 2).toFixed(3));
      photo.setAttribute('y', ((100 - ph) / 2).toFixed(3));
      photo.setAttribute('width', pw.toFixed(3));
      photo.setAttribute('height', ph.toFixed(3));
    }
    setText('railSubjectName', ac.label);
    setText('railSubjectEn', ac.en.toUpperCase());
    setText('railConfidence', scoreText(res.active.score) + ' 分 · PRED');
    $('railSource').textContent = '真实图 #' + (ACTIVE_IMAGE.id || '—') + ' · COCO val2017 · ' +
      (DATA.model || 'Faster R-CNN');

    predBox.setAttribute('x', p.x.toFixed(2));
    predBox.setAttribute('y', p.y.toFixed(2));
    predBox.setAttribute('width', p.w.toFixed(2));
    predBox.setAttribute('height', p.h.toFixed(2));
    predBox.setAttribute('aria-label',
      '预测框：左上角 (' + fmt(p.x, 1) + ', ' + fmt(p.y, 1) + ')，宽 ' + fmt(p.w, 1) +
      '、高 ' + fmt(p.h, 1) + '，与 GT 的 IoU ' + fmt(res.overlap.iou, 4) +
      '，当前' + (res.active.hit ? '命中' : '未命中'));

    var ix = Math.max(gt.x, p.x);
    var iy = Math.max(gt.y, p.y);
    var iw = Math.max(0, Math.min(gt.x + gt.w, p.x + p.w) - ix);
    var ih = Math.max(0, Math.min(gt.y + gt.h, p.y + p.h) - iy);

    ['interRect', 'interHatchRect'].forEach(function (id) {
      var el = $(id);
      el.setAttribute('x', ix.toFixed(2));
      el.setAttribute('y', iy.toFixed(2));
      el.setAttribute('width', iw.toFixed(2));
      el.setAttribute('height', ih.toFixed(2));
    });

    var interLabel = $('interLabel');
    interLabel.setAttribute('x', (ix + iw / 2).toFixed(2));
    interLabel.setAttribute('y', (iy + ih / 2 + 2.2).toFixed(2));
    interLabel.style.opacity = iw > 2 && ih > 2 ? '0.9' : '0';

    var gtLabel = $('gtLabel');
    gtLabel.setAttribute('x', (gt.x + 1.2).toFixed(2));
    gtLabel.setAttribute('y', (gt.y + 3.4).toFixed(2));

    var predLabel = $('predLabel');
    var lx = clamp(p.x + 1.2, 2, 98);
    var ly = p.y + p.h + 3.1;
    if (ly > 97.5) { ly = p.y + p.h - 1.6; }
    predLabel.setAttribute('x', lx.toFixed(2));
    predLabel.setAttribute('y', ly.toFixed(2));
    predLabel.setAttribute('text-anchor', 'start');

    predResize.setAttribute('transform',
      'translate(' + (p.x + p.w - 0.8).toFixed(2) + ' ' + (p.y + p.h - 0.8).toFixed(2) + ')');
  }

  /* ---------------------------------------------------------- ledger */

  function syncLedger(res) {
    var o = res.overlap;
    setText('interArea', String(Math.round(o.inter)), true);
    setText('unionArea', String(Math.round(o.union)), true);
    setText('iouFormula', fmt(o.iou, 4), true);
    setText('iouValue', fmt(o.iou, 4), true);
    setText('iouPercent', pct(o.iou, 1), true);
    setText('railIou', fmt(o.iou, 4), true);
    setText('gtArea', String(Math.round(o.gtArea)), true);
    setText('predArea', String(Math.round(o.predArea)), true);
    setText('gtOnly', String(Math.round(o.gtOnly)), true);
    setText('predOnly', String(Math.round(o.predOnly)), true);
    setText('stackUnion', String(Math.round(o.union)) + ' u²');
    setText('sumGtOnly', String(Math.round(o.gtOnly)), true);
    setText('sumInter', String(Math.round(o.inter)), true);
    setText('sumPredOnly', String(Math.round(o.predOnly)), true);
    setText('sumUnion', String(Math.round(o.union)), true);

    var total = o.union || 1;
    $('stackGtOnly').style.width = (o.gtOnly / total * 100).toFixed(3) + '%';
    $('stackInter').style.width = (o.inter / total * 100).toFixed(3) + '%';
    $('stackPredOnly').style.width = (o.predOnly / total * 100).toFixed(3) + '%';

    var ring = $('iouRingProgress');
    var circumference = 2 * Math.PI * 49;
    ring.style.strokeDasharray = circumference.toFixed(2);
    ring.style.strokeDashoffset = (circumference * (1 - o.iou)).toFixed(2);
    ring.style.stroke = res.active.hit ? 'var(--hit)' : 'var(--pred)';
    $('iouRing').setAttribute('aria-label',
      'IoU ' + fmt(o.iou, 4) + '，交叠面积 ' + Math.round(o.inter) + '，并集面积 ' + Math.round(o.union));
  }

  /* --------------------------------------------------------- verdict */

  function syncVerdict(res) {
    var hit = !!res.active.hit;
    var cmp = hit ? '≥' : '<';
    var equationText = 'IoU ' + fmt(res.overlap.iou, 4) + ' ' + cmp + ' τ ' + fmt(res.tau, 2) +
      '，判为 ' + (hit ? 'TP' : 'FP');
    setText('verdictIou', fmt(res.overlap.iou, 4), true);
    setText('tauValue', fmt(res.tau, 2), true);
    setText('tauOut', fmt(res.tau, 2));
    setText('verdictCmp', cmp, true);
    $('verdictEquation').setAttribute('aria-label', equationText);

    var stamp = $('verdictStamp');
    var role = hit ? 'tp' : 'fp';
    var changed = lastVerdictRole !== null && lastVerdictRole !== role;
    stamp.setAttribute('data-role', role);
    $('verdictRole').textContent = hit ? 'TP' : 'FP';
    $('verdictRoleZh').textContent = hit ? '命中' : '误报';
    stamp.querySelector('.stamp-en').textContent = hit ? 'MATCH' : 'MISS';
    if (changed) {
      stamp.classList.remove('is-flipping');
      void stamp.offsetWidth;
      stamp.classList.add('is-flipping');
    }
    lastVerdictRole = role;

    $('verdictSentence').textContent = hit
      ? 'IoU ' + fmt(res.overlap.iou, 4) + ' ≥ τ ' + fmt(res.tau, 2) + '，活预测记 TP，匹配结果进入下方成绩单。'
      : 'IoU ' + fmt(res.overlap.iou, 4) + ' < τ ' + fmt(res.tau, 2) + '，活预测记 FP；TP / FN 的增减还取决于贪心匹配。';

    var margin = res.overlap.iou - res.tau;
    var marginText = (margin >= 0 ? '+' : '−') + fmt(Math.abs(margin), 4);
    setText('gateMargin', marginText, true);
    $('gateMarginRow').setAttribute('data-state', margin >= 0 ? 'positive' : 'negative');

    var tauPct = res.tau * 100;
    var iouPctGate = res.overlap.iou * 100;
    $('gateFpZone').style.width = tauPct.toFixed(2) + '%';
    $('gateTpZone').style.width = (100 - tauPct).toFixed(2) + '%';
    var tauMarker = $('gateTauMarker');
    var iouMarker = $('gateIouMarker');
    tauMarker.style.left = tauPct.toFixed(2) + '%';
    iouMarker.style.left = iouPctGate.toFixed(2) + '%';
    tauMarker.classList.toggle('is-right', tauPct > 78);
    iouMarker.classList.toggle('is-right', iouPctGate > 78);
    tauMarker.classList.toggle('is-left', tauPct < 12);
    iouMarker.classList.toggle('is-left', iouPctGate < 22);
    setText('gateTauLabel', 'τ ' + fmt(res.tau, 2));
    setText('gateIouLabel', 'IoU ' + fmt(res.overlap.iou, 4));
    $('iouGate').setAttribute('aria-label',
      'IoU ' + fmt(res.overlap.iou, 4) + '，阈值 ' + fmt(res.tau, 2) + '，判定余量 ' + marginText +
      '，判为 ' + (hit ? 'TP' : 'FP'));
  }

  /* ------------------------------------------------------- scoreboard */

  function paintConfidenceLens() {
    var strip = $('confidenceStrip');
    if (!strip) { return; }
    var lens = lensState.hover || lensState.focus;
    if (lens) {
      strip.setAttribute('data-lens', lens);
    } else {
      strip.removeAttribute('data-lens');
    }
    Array.prototype.forEach.call(document.querySelectorAll('.count-card[data-lens]'), function (card) {
      card.classList.toggle('is-lens-on', card.getAttribute('data-lens') === lens);
    });
    drawConfidence(lastResult);
  }

  function bindConfidenceLens() {
    Array.prototype.forEach.call(document.querySelectorAll('.count-card[data-lens]'), function (card) {
      var lens = card.getAttribute('data-lens');
      card.addEventListener('mouseenter', function () {
        lensState.hover = lens;
        paintConfidenceLens();
      });
      card.addEventListener('mouseleave', function () {
        if (lensState.hover === lens) { lensState.hover = null; }
        paintConfidenceLens();
      });
      card.addEventListener('focus', function () {
        if (!lensState.hover) {
          lensState.focus = lens;
          paintConfidenceLens();
        }
      });
      card.addEventListener('blur', function () {
        if (lensState.focus === lens) { lensState.focus = null; }
        paintConfidenceLens();
      });
    });
  }

  /* 04 contains thousands of tiny marks. Painting them as nodes made every
     confidence step recalculate style and paint for 7,915 elements; one
     canvas per class keeps the same marks while the gate drags at frame rate. */
  function confidenceColors() {
    if (confColors) { return confColors; }
    var cs = window.getComputedStyle(document.documentElement);
    confColors = {
      hit: cs.getPropertyValue('--hit').trim() || '#3d7a57',
      miss: cs.getPropertyValue('--pred').trim() || '#c4654e',
      card: cs.getPropertyValue('--card').trim() || '#f7f1e7',
      ink: cs.getPropertyValue('--ink').trim() || '#20201d'
    };
    return confColors;
  }

  function sizeConfidenceRow(row) {
    var w = row.track.clientWidth;
    var h = row.track.clientHeight;
    if (!w || !h) { row.w = 0; return false; }
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var pw = Math.max(1, Math.round(w * dpr));
    var ph = Math.max(1, Math.round(h * dpr));
    var changed = row.canvas.width !== pw || row.canvas.height !== ph;
    if (changed) {
      row.canvas.width = pw;
      row.canvas.height = ph;
    }
    row.w = w;
    row.h = h;
    row.dpr = dpr;
    return changed;
  }

  function confidenceBarTitle(c, p) {
    return (c.label || c.key) + ' #' + p.id + ' · 置信度 ' + p.score +
      ' · IoU ' + fmt(p.iou, 3) + ' · ' +
      (p.adopted ? (p.hit ? 'TP · 已采纳命中' : 'FP · 已采纳未命中')
        : (p.hit ? '未采纳命中' : '未采纳未命中'));
  }

  function drawConfidence(res) {
    if (!res) { return; }
    var lens = lensState.hover || lensState.focus;
    var colors = confidenceColors();
    M.CLASSES.forEach(function (c) {
      var row = confRows[c.key];
      if (!row || !row.w || !row.h) { return; }
      var ctx = row.canvas.getContext('2d');
      var current = c.key === res.activeClass;
      ctx.setTransform(row.dpr, 0, 0, row.dpr, 0, 0);
      ctx.clearRect(0, 0, row.w, row.h);
      row.preds.forEach(function (p) {
        var alpha;
        if (lens) {
          var lensMatch = lens === 'tp' ? (p.adopted && p.hit)
            : lens === 'fp' ? (p.adopted && !p.hit)
              : (!p.adopted && p.hit);
          alpha = !current ? 0.08 : (lensMatch ? (p.adopted ? 1 : 0.38) : 0.08);
        } else if (p.active) {
          alpha = 1;
        } else if (!p.adopted) {
          alpha = 0.19;
        } else {
          alpha = p.hit ? 0.8 : 0.65;
        }
        var barH = Math.min(row.h * (35 + clamp(p.score, 0, 100) * 0.55) / 100, 24);
        var x = clamp(100 - p.score, 0, 100) / 100 * row.w;
        var barW = p.active ? 4 : 3;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.hit ? colors.hit : colors.miss;
        ctx.fillRect(x - barW / 2, row.h - barH, barW, barH);
        if (p.active) {
          ctx.strokeStyle = colors.card;
          ctx.lineWidth = 1;
          ctx.strokeRect(x - barW / 2 - 1, row.h - barH - 1, barW + 2, barH + 2);
          ctx.strokeStyle = colors.ink;
          ctx.strokeRect(x - barW / 2 - 2, row.h - barH - 2, barW + 4, barH + 4);
        }
      });
      ctx.globalAlpha = 1;
    });
  }

  function nearestConfidence(row, target) {
    var lo = 0;
    var hi = row.preds.length - 1;
    var idx = 0;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (row.preds[mid].score >= target) { idx = mid; lo = mid + 1; }
      else { hi = mid - 1; }
    }
    var best = row.preds[idx];
    var next = row.preds[idx + 1];
    if (next && Math.abs(next.score - target) < Math.abs(best.score - target)) { best = next; }
    return best;
  }

  function bindConfidenceCanvas(row, c) {
    row.canvas.addEventListener('mousemove', function (evt) {
      var rect = row.canvas.getBoundingClientRect();
      if (!rect.width) { return; }
      var target = clamp(100 - (evt.clientX - rect.left) / rect.width * 100, 0, 100);
      var p = nearestConfidence(row, target);
      var text = confidenceBarTitle(c, p);
      if (row.canvas.title !== text) { row.canvas.title = text; }
    });
    row.canvas.addEventListener('mouseleave', function () {
      row.canvas.removeAttribute('title');
    });
  }

  function observeConfidenceRows() {
    if (confResizeObserver || typeof ResizeObserver !== 'function') { return; }
    confResizeObserver = new ResizeObserver(function () {
      var changed = false;
      M.CLASSES.forEach(function (c) {
        var row = confRows[c.key];
        if (row && sizeConfidenceRow(row)) { changed = true; }
      });
      if (changed) { drawConfidence(lastResult); }
    });
    M.CLASSES.forEach(function (c) {
      var row = confRows[c.key];
      if (row) { confResizeObserver.observe(row.track); }
    });
  }

  function syncScore(res) {
    var a = res.activeClassResult;
    var allKept = 0;
    res.classes.forEach(function (c) { allKept += c.kept; });
    setText('confidenceSubtitle', '· 真实模型输出', false);
    setText('predTotal', String(M.PREDICTIONS.length), false);
    setText('activeClassKeptLabel', a.label, false);
    setText('activeClassTotal', String(a.predictions.length), false);
    setText('activeLegendId', '#' + res.active.id, false);
    setText('activeLegendScore', scoreText(res.active.score), false);
    setText('precisionValue', fmt(a.precision, 3), true);
    setText('recallValue', fmt(a.recall, 3), true);
    setText('f1Value', fmt(a.f1, 3), true);
    setText('tpCount', String(a.tp), true);
    setText('fpCount', String(a.fp), true);
    setText('fnCount', String(a.fn), true);
    setText('keptCount', String(allKept), true);
    setText('classKeptCount', String(a.kept), true);

    $('tpCard').setAttribute('data-active', res.active.hit ? 'true' : 'false');
    $('fpCard').setAttribute('data-active', res.active.hit ? 'false' : 'true');
    $('fnCard').setAttribute('data-active', res.active.hit ? 'false' : 'true');
    $('tpCard').setAttribute('aria-label', 'TP ' + a.tp + '，命中且被采纳；悬停或聚焦可高亮置信度分布中的对应条');
    $('fpCard').setAttribute('aria-label', 'FP ' + a.fp + '，已采纳但未命中；悬停或聚焦可高亮置信度分布中的对应条');
    $('fnCard').setAttribute('aria-label', 'FN ' + a.fn + '，漏检；悬停或聚焦可高亮未采纳命中和未匹配 GT');

    res.classes.forEach(function (c) {
      var row = confRows[c.key];
      if (row) { row.preds = c.predictions; }
      var keptEl = classKeptEls[c.key];
      if (keptEl) { keptEl.textContent = String(c.kept); }
    });

    var hits = a.raw.length ? a.raw[a.raw.length - 1].tp : 0;
    var unadoptedHits = hits - a.tp;
    var unadoptedMiss = a.predictions.length - a.kept - unadoptedHits;
    var unmatchedGt = a.gtCount - hits;
    setText('ledgerTpP', 'TP ' + a.tp);
    setText('ledgerFpP', 'FP ' + a.fp);
    setText('ledgerUnhit', '未采纳命中 ' + unadoptedHits);
    setText('ledgerUnmiss', '未采纳未命中 ' + unadoptedMiss);
    setText('ledgerTpG', 'TP ' + a.tp);
    setText('ledgerFn', 'FN ' + a.fn);
    setText('ledgerFnBreak', '（未采纳命中 ' + unadoptedHits + ' + 未匹配 GT ' + unmatchedGt + '）');
    var predTag = document.querySelector('#confPredictionLedger .ledger-tag');
    var gtTag = document.querySelector('#confGtLedger .ledger-tag');
    if (predTag) { predTag.textContent = a.label + '预测 ' + a.predictions.length; }
    if (gtTag) { gtTag.textContent = a.label + ' GT ' + a.gtCount; }
    var ledger = $('confLedger');
    if (ledger) {
      ledger.setAttribute('aria-label',
        a.label + '类预测 ' + a.predictions.length + ' 条 = TP ' + a.tp + ' + FP ' + a.fp +
        ' + 未采纳命中 ' + unadoptedHits + ' + 未采纳未命中 ' + unadoptedMiss +
        '；' + a.label + '类 GT ' + a.gtCount + ' 个 = TP ' + a.tp + ' + FN ' + a.fn +
        '（未采纳命中 ' + unadoptedHits + ' + 未匹配 GT ' + unmatchedGt + '）');
    }
    Array.prototype.forEach.call(document.querySelectorAll('.conf-row'), function (row) {
      row.classList.toggle('is-current', row.getAttribute('data-class') === a.key);
    });
    paintConfidenceLens();

    var line = $('confThresholdLine');
    if (line) {
      var lx = clamp(100 - res.conf, 0, 100);
      line.style.left = lx.toFixed(2) + '%';
      line.setAttribute('data-label', 'c ' + res.conf);
      line.classList.toggle('is-right', lx > 82);
      line.classList.toggle('is-left', lx < 18);
    }
    var activeLabel = $('confActiveLabel');
    if (activeLabel && res.active) {
      activeLabel.textContent = '活 #' + res.active.id + ' · 分数固定 ' + scoreText(res.active.score);
    }
    $('confidenceStrip').setAttribute('aria-label',
      '真实检测预测共 ' + M.PREDICTIONS.length + ' 条，按置信度从 100 到 0 排列；置信度门槛 c ' +
      res.conf + '：' + res.classes.map(function (c) {
        return c.label + ' ' + c.kept + '/' + c.predictions.length + ' 条采纳';
      }).join('，') + '。');
    var countsEl = document.querySelector('.confidence-counts');
    if (countsEl) {
      countsEl.setAttribute('aria-label',
        '全部类别采纳 ' + allKept + '/' + M.PREDICTIONS.length + ' 条，' + a.label + '类采纳 ' +
        a.kept + '/' + a.predictions.length + ' 条');
    }
  }

  function buildConfidenceStrip() {
    var strip = $('confidenceStrip');
    strip.innerHTML = '';
    confRows = {};
    classKeptEls = {};
    M.CLASSES.forEach(function (c) {
      var preds = M.PREDICTIONS.filter(function (p) { return p.cls === c.key; })
        .sort(function (a, b) { return b.score - a.score || a.id - b.id; });
      var row = document.createElement('div');
      row.className = 'conf-row';
      row.setAttribute('data-class', c.key);
      row.innerHTML =
        '<span class="conf-cat"><b>' + c.label + '</b><small>' + c.en + '</small></span>' +
        '<div class="conf-track"><canvas class="conf-canvas" aria-hidden="true"></canvas></div>' +
        '<span class="conf-kept"><b data-kept-for="' + c.key + '">0</b><span>/' + preds.length + '</span><small>采纳</small></span>';
      var track = row.querySelector('.conf-track');
      var canvas = row.querySelector('.conf-canvas');
      classKeptEls[c.key] = row.querySelector('[data-kept-for]');
      strip.appendChild(row);
      var model = { row: row, track: track, canvas: canvas, preds: preds, w: 0, h: 0, dpr: 1 };
      confRows[c.key] = model;
      sizeConfidenceRow(model);
      bindConfidenceCanvas(model, c);
    });
    observeConfidenceRows();
  }

  /* ------------------------------------------------------------ PR / AP */

  function curvePath(curve, closeToBaseline) {
    if (!curve || !curve.length) { return ''; }
    var H = 62;
    var x = function (r) { return (r * 100).toFixed(3); };
    var y = function (p) { return (H - p * H).toFixed(3); };
    var d = 'M ' + x(curve[0].recall) + ' ' + y(curve[0].precision);
    for (var i = 1; i < curve.length; i += 1) {
      d += ' L ' + x(curve[i].recall) + ' ' + y(curve[i - 1].precision);
      d += ' L ' + x(curve[i].recall) + ' ' + y(curve[i].precision);
    }
    if (closeToBaseline) {
      var last = curve[curve.length - 1];
      d += ' L ' + x(last.recall) + ' ' + H + ' L ' + x(curve[0].recall) + ' ' + H + ' Z';
    }
    return d;
  }

  function buildPRLegend() {
    var legend = $('prLegend');
    if (!legend) { return; }
    legend.innerHTML = '';
    prLegendItems = {};
    M.CLASSES.forEach(function (c) {
      var span = document.createElement('span');
      span.setAttribute('data-legend-class', c.key);
      span.innerHTML = '<i></i>' + c.label;
      legend.appendChild(span);
      prLegendItems[c.key] = span;
    });
  }

  function syncPR(res) {
    var active = res.activeClassResult;
    var currentPath = null;
    var curveGroup = $('curveGroup');

    res.classes.forEach(function (c) {
      var path = curvePaths[c.key];
      if (!path) {
        path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('data-class', c.key);
        $('curveGroup').appendChild(path);
        curvePaths[c.key] = path;
      }
      var d = curvePath(c.curve, false);
      if (prPathCache[c.key] !== d) {
        path.setAttribute('d', d);
        prPathCache[c.key] = d;
      }
      var pathClass = c.key === res.activeClass ? 'is-current' : 'is-muted';
      if (path.getAttribute('class') !== pathClass) { path.setAttribute('class', pathClass); }
      if (prLegendItems[c.key]) {
        var legendOn = c.key === res.activeClass;
        if (prLegendItems[c.key].classList.contains('is-current') !== legendOn) {
          prLegendItems[c.key].classList.toggle('is-current', legendOn);
        }
      }
      if (c.key === res.activeClass) { currentPath = path; }
    });
    if (currentPath && currentPath !== curveGroup.lastElementChild) {
      curveGroup.appendChild(currentPath);
    }
    var areaD = curvePath(active.curve, true);
    if (prAreaPathCache !== areaD) {
      $('apArea').setAttribute('d', areaD);
      prAreaPathCache = areaD;
    }

    setText('apValue', fmt(active.ap, 3), true);
    setText('apSubject', active.label + ' · ' + active.en, false);
    setText('tabApLabel', active.label + ' AP', false);
    setText('prCaption', 'VOC 全点插值 · 淡线为其余 7 类 · 积分至最大召回', false);
    $('tabAp').textContent = fmt(active.ap, 3);
    syncPRWorkpoint(res);
  }

  /* The crosshair and working-point copy are the only PR visuals that move
     with confidence. AP, the curves and the filled area stay untouched. */
  function syncPRWorkpoint(res) {
    var active = res.activeClassResult;
    var wp = active.workingPoint;
    var px = wp.recall * 100;
    var py = 62 - wp.precision * 62;
    $('workVLine').setAttribute('x1', px.toFixed(3));
    $('workVLine').setAttribute('x2', px.toFixed(3));
    $('workHLine').setAttribute('y1', py.toFixed(3));
    $('workHLine').setAttribute('y2', py.toFixed(3));

    var cross = $('prCrosshair');
    cross.style.left = px.toFixed(3) + '%';
    cross.style.bottom = ((wp.precision * 100)).toFixed(3) + '%';
    // Keep the wider work-point label inside the plot at every viewport.
    cross.setAttribute('data-edge', wp.recall >= 0.25 && wp.recall <= 0.65
      ? 'center'
      : (wp.recall > 0.65 ? 'right' : 'left'));
    $('crosshairLabel').textContent = 'P ' + fmt(wp.precision, 3) + ' · R ' + fmt(wp.recall, 3) + ' · c ' + res.conf;

    $('prWorkpoint').textContent = active.kept > 0
      ? '准星 ← 04 ' + active.label + '类采纳集：TP ' + active.tp + ' + FP ' + active.fp + ' = ' + active.kept +
        ' 条 → P ' + active.tp + '/' + active.kept + '=' + fmt(wp.precision, 3) +
        '，R ' + active.tp + '/' + active.gtCount + '=' + fmt(wp.recall, 3)
      : '准星 ← 04 ' + active.label + '类：c=' + res.conf + ' 没有采纳预测，工作点未定义；AP 面积仍照常积分';
    $('prChart').setAttribute('aria-label',
      '真实数据 PR 曲线；当前' + active.label + '类 AP ' + fmt(active.ap, 3) + '，工作点 Precision ' +
      fmt(wp.precision, 3) + '、Recall ' + fmt(wp.recall, 3) +
      '，来自 04 ' + active.label + '类采纳集，置信度门槛 c=' + res.conf);
  }

  /* --------------------------------------------------------------- mAP */

  function buildMapBars() {
    var wrap = $('mapBars');
    wrap.innerHTML = '';
    mapRows = {};
    mapRowCache = {};
    M.CLASSES.forEach(function (c) {
      var row = document.createElement('div');
      row.className = 'map-row';
      row.setAttribute('data-class', c.key);
      row.title = c.label + '（' + c.en + '）';
      row.innerHTML =
        '<span class="map-cat">' + c.label + '<small>' + c.en + '</small></span>' +
        '<span class="map-track"><span class="map-bar-fill"></span></span>' +
        '<span class="map-val">0.000</span>';
      wrap.appendChild(row);
      mapRows[c.key] = row;
      mapRowCache[c.key] = {
        width: null, value: null,
        fill: row.querySelector('.map-bar-fill'), valueEl: row.querySelector('.map-val')
      };
    });
    var line = document.createElement('span');
    line.className = 'map-average-line';
    line.id = 'mapAverageLine';
    wrap.appendChild(line);
  }

  function syncMap(res) {
    res.classes.forEach(function (c) {
      var row = mapRows[c.key];
      var cache = mapRowCache[c.key];
      if (!row || !cache) { return; }
      var width = (c.ap * 100).toFixed(2) + '%';
      if (cache.width !== width) {
        cache.fill.style.width = width;
        cache.width = width;
      }
      var valueText = fmt(c.ap, 3);
      if (cache.value !== valueText) {
        cache.valueEl.textContent = valueText;
        cache.value = valueText;
      }
      row.classList.toggle('is-current', c.key === res.activeClass);
    });
    setText('mapValue', fmt(res.map, 3), true);
    var fullFormula = '(' + res.classes.map(function (c) { return fmt(c.ap, 3); }).join(' + ') + ') ÷ ' + res.classes.length;
    $('mapFormula').textContent = 'Σ ' + res.classes.length + ' 个 AP ÷ ' + res.classes.length + ' = ' + fmt(res.map, 3);
    $('mapFormula').title = fullFormula + ' = ' + fmt(res.map, 3);
    setText('mapAsideLabel', res.classes.length + ' 类 AP 算术平均', false);
    setText('mapTauLabel', fmt(res.tau, 2));
    setText('mapSubTau', fmt(res.tau, 2));
    $('mapBars').setAttribute('aria-label',
      res.classes.length + ' 类 AP：' + res.classes.map(function (c) { return c.label + ' ' + fmt(c.ap, 3); }).join('，') +
      '；mAP ' + fmt(res.map, 3) + '。' + fullFormula);
    $('mapConclusion').textContent = res.activeClassResult.label + ' AP ' + fmt(res.activeClassResult.ap, 3) + ' · mAP ' + fmt(res.map, 3) +
      (res.active.hit ? '：活预测判为 TP；' + res.classes.length + ' 类 AP 取算术平均。' : '：活预测判为 FP；mAP 随 ' + res.classes.length + ' 类 AP 实时重算。');
    $('tabMap').textContent = fmt(res.map, 3);
    $('tabIou').textContent = fmt(res.overlap.iou, 4);
    positionMapAverage(false);
  }

  function positionMapAverage(forceMeasure) {
    var line = $('mapAverageLine');
    var track = document.querySelector('#mapBars .map-track');
    if (!line || !track || !lastResult) { return; }
    if (forceMeasure || !mapGeom) {
      var trackRect = track.getBoundingClientRect();
      var wrapRect = $('mapBars').getBoundingClientRect();
      mapGeom = { offset: trackRect.left - wrapRect.left, width: trackRect.width };
    }
    if (!mapGeom.width) { line.style.display = 'none'; return; }
    line.style.display = 'block';
    line.style.left = (mapGeom.offset + mapGeom.width * lastResult.map).toFixed(1) + 'px';
  }

  /* --------------------------------------------------------- top status */

  function syncStatus(res) {
    var chip = document.querySelector('.status-chip');
    var text = 'IoU ' + fmt(res.overlap.iou, 4) + ' · ' + (res.active.hit ? 'TP' : 'FP');
    $('hudState').textContent = text;
    if (chip) {
      chip.classList.toggle('is-fp', !res.active.hit);
      chip.setAttribute('aria-label', text);
    }
    document.title = res.active.hit
      ? '指标推导台 · IoU ' + fmt(res.overlap.iou, 4) + ' · mAP ' + fmt(res.map, 3)
      : '指标推导台 · IoU ' + fmt(res.overlap.iou, 4) + ' · FP';
  }

  /* --------------------------------------------------------- narration */

  function narrate(prev, next, cause) {
    if (!prev) { return; }
    var a = prev;
    var b = next;
    var pi = fmt(a.overlap.iou, 4);
    var ni = fmt(b.overlap.iou, 4);
    if (a.active.hit !== b.active.hit) {
      if (b.active.hit) {
        return 'IoU ' + ni + ' 越过 τ=' + fmt(b.tau, 2) + '：FP→TP，成绩单 TP 格亮起，PR/AP 与 mAP 随之重算。';
      }
      return 'IoU ' + ni + ' 跌破 τ=' + fmt(b.tau, 2) + '：TP→FP，' + b.activeClassResult.label +
        '类成绩单、PR/AP 与 mAP 随之重算。';
    }
    if (cause === 'conf') {
      var ac = a.activeClassResult;
      var bc = b.activeClassResult;
      return '置信度门槛 c ' + a.conf + '→' + b.conf + '：' + bc.label + '采纳 ' + ac.kept + '→' + bc.kept +
        ' 条，TP ' + ac.tp + '→' + bc.tp + '，FP ' + ac.fp + '→' + bc.fp +
        '；PR 准星移动，AP ' + fmt(ac.ap, 3) + ' 不变。';
    }
    if (cause === 'tau') {
      return 'τ ' + fmt(a.tau, 2) + '→' + fmt(b.tau, 2) + '：TP ' + a.activeClassResult.tp +
        '→' + b.activeClassResult.tp + '，' + b.activeClassResult.label + ' AP ' + fmt(a.activeClassResult.ap, 3) +
        '→' + fmt(b.activeClassResult.ap, 3) + '，mAP 同步重算。';
    }
    if (cause === 'reset') {
      var rc = b.activeClassResult;
      return '已重置：IoU ' + ni + ' · τ ' + fmt(b.tau, 2) + ' · c ' + b.conf + '；' +
        rc.label + '回到 TP ' + rc.tp + ' / FP ' + rc.fp + ' / FN ' + rc.fn + '。';
    }
    if (cause === 'resize') {
      return '预测框缩放至 ' + b.pred.w.toFixed(1) + '×' + b.pred.h.toFixed(1) +
        '：∩ ' + Math.round(a.overlap.inter) + '→' + Math.round(b.overlap.inter) +
        ' u²，IoU ' + pi + '→' + ni + '，AP ' + fmt(a.activeClassResult.ap, 3) +
        '→' + fmt(b.activeClassResult.ap, 3) + '。';
    }
    return 'IoU ' + pi + '→' + ni + '：∩ ' + Math.round(a.overlap.inter) + '→' +
      Math.round(b.overlap.inter) + ' u²，判定保持 ' + (b.active.hit ? 'TP' : 'FP') +
      '，AP ' + fmt(a.activeClassResult.ap, 3) + '→' + fmt(b.activeClassResult.ap, 3) + '。';
  }

  function flushNarration() {
    narrationTimer = null;
    var pending = pendingNarration;
    pendingNarration = null;
    if (!pending || !lastResult) { return; }
    var line = $('liveNarration');
    var text = narrate(pending.prev, lastResult, pending.cause);
    if (line && text) { line.textContent = text; }
  }

  /* A drag or held arrow key renders continuously. Keep the earliest state
     and latest result, and announce once, 300 ms after the burst settles. */
  function scheduleNarration(prev, cause) {
    if (!prev) { return; }
    if (!pendingNarration) {
      pendingNarration = { prev: prev, cause: cause };
    } else {
      pendingNarration.cause = cause;
    }
    if (narrationTimer) { clearTimeout(narrationTimer); }
    narrationTimer = setTimeout(flushNarration, NARRATION_DELAY);
  }

  /* ------------------------------------------------------------- render */

  function render(cause, options) {
    var opts = options || {};
    var prev = lastResult;
    var res = M.evaluate({ pred: state.pred, tau: state.tau, conf: state.conf });
    lastResult = res;

    /* Confidence changes adoption only. Geometry, matching, PR curves and
       AP are all invariant here, so leave those panels alone. */
    if (cause === 'conf') {
      syncScore(res);
      syncPRWorkpoint(res);
    } else {
      syncCanvas(res);
      syncLedger(res);
      syncVerdict(res);
      syncScore(res);
      syncPR(res);
      syncMap(res);
      syncStatus(res);
    }

    $('tauRange').value = String(state.tau);
    $('confRange').value = String(state.conf);
    $('tauOut').textContent = fmt(state.tau, 2);
    $('confOut').textContent = String(state.conf);

    Array.prototype.forEach.call(document.querySelectorAll('[data-preset]'), function (btn) {
      var geo = PRESET_GEOMETRY[btn.getAttribute('data-preset')];
      btn.setAttribute('aria-pressed', geo && sameRect(state.pred, geo) ? 'true' : 'false');
    });

    flushPulses();
    if (!opts.silent) {
      dismissDragCallout();
      scheduleNarration(prev, cause);
    }
  }

  /* ---------------------------------------------------------- pointers */

  function pointerToSvg(evt) {
    var pt = svg.createSVGPoint();
    pt.x = evt.clientX;
    pt.y = evt.clientY;
    var ctm = svg.getScreenCTM();
    return ctm ? pt.matrixTransform(ctm.inverse()) : { x: 0, y: 0 };
  }

  function startDrag(evt, mode) {
    if (evt.button !== undefined && evt.button !== 0) { return; }
    evt.preventDefault();
    var p = pointerToSvg(evt);
    drag = {
      mode: mode,
      pointerId: evt.pointerId,
      startX: p.x,
      startY: p.y,
      origin: { x: state.pred.x, y: state.pred.y, w: state.pred.w, h: state.pred.h }
    };
    predBox.classList.add('is-dragging');
    try { svg.setPointerCapture(evt.pointerId); } catch (err) { /* no-op */ }
    try { svg.focus({ preventScroll: true }); } catch (err) { svg.focus(); }
  }

  function moveDrag(evt) {
    if (!drag || evt.pointerId !== drag.pointerId) { return; }
    evt.preventDefault();
    var p = pointerToSvg(evt);
    var dx = p.x - drag.startX;
    var dy = p.y - drag.startY;
    if (drag.mode === 'move') {
      state.pred.x = clamp(drag.origin.x + dx, 0, 100 - state.pred.w);
      state.pred.y = clamp(drag.origin.y + dy, 0, 100 - state.pred.h);
    } else {
      state.pred.w = clamp(drag.origin.w + dx, 8, 100 - state.pred.x);
      state.pred.h = clamp(drag.origin.h + dy, 8, 100 - state.pred.y);
    }
    render(drag.mode, {});
  }

  function endDrag(evt) {
    if (!drag) { return; }
    if (evt && evt.pointerId !== undefined && evt.pointerId !== drag.pointerId) { return; }
    predBox.classList.remove('is-dragging');
    if (evt && svg.hasPointerCapture && svg.hasPointerCapture(evt.pointerId)) {
      try { svg.releasePointerCapture(evt.pointerId); } catch (err) { /* no-op */ }
    }
    drag = null;
  }

  predBox.addEventListener('pointerdown', function (evt) { startDrag(evt, 'move'); });
  predResize.addEventListener('pointerdown', function (evt) {
    evt.stopPropagation();
    startDrag(evt, 'resize');
  });
  svg.addEventListener('pointermove', moveDrag);
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);

  /* ---------------------------------------------------------- keyboard */

  svg.addEventListener('keydown', function (evt) {
    var key = evt.key;
    if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') { return; }
    evt.preventDefault();
    var step = evt.shiftKey ? 5 : 1;
    var p = state.pred;
    if (evt.altKey) {
      if (key === 'ArrowRight' || key === 'ArrowDown') {
        if (key === 'ArrowRight') { p.w = clamp(p.w + step, 8, 100 - p.x); }
        else { p.h = clamp(p.h + step, 8, 100 - p.y); }
      } else if (key === 'ArrowLeft') {
        p.w = clamp(p.w - step, 8, 100 - p.x);
      } else {
        p.h = clamp(p.h - step, 8, 100 - p.y);
      }
      render('resize', {});
    } else {
      if (key === 'ArrowLeft') { p.x = clamp(p.x - step, 0, 100 - p.w); }
      if (key === 'ArrowRight') { p.x = clamp(p.x + step, 0, 100 - p.w); }
      if (key === 'ArrowUp') { p.y = clamp(p.y - step, 0, 100 - p.h); }
      if (key === 'ArrowDown') { p.y = clamp(p.y + step, 0, 100 - p.h); }
      render('move', {});
    }
  });

  /* ---------------------------------------------------------- controls */

  Array.prototype.forEach.call(document.querySelectorAll('[data-preset]'), function (btn) {
    btn.addEventListener('click', function () {
      var geo = PRESET_GEOMETRY[btn.getAttribute('data-preset')];
      if (!geo) { return; }
      state.pred = { x: geo.x, y: geo.y, w: geo.w, h: geo.h };
      render('preset', {});
      svg.focus({ preventScroll: true });
    });
  });

  $('tauRange').addEventListener('input', function () {
    state.tau = M.clamp(Number(this.value), 0.3, 0.9);
    render('tau', {});
  });
  $('confRange').addEventListener('input', function () {
    state.conf = M.clamp(Number(this.value), 0, 100);
    render('conf', {});
  });

  $('resetBtn').addEventListener('click', function () {
    state.pred = { x: DEFAULT.pred.x, y: DEFAULT.pred.y, w: DEFAULT.pred.w, h: DEFAULT.pred.h };
    state.tau = DEFAULT.tau;
    state.conf = DEFAULT.conf;
    render('reset', {});
    svg.focus({ preventScroll: true });
  });

  document.addEventListener('keydown', function (evt) {
    if ((evt.key === 'r' || evt.key === 'R') && !evt.metaKey && !evt.ctrlKey && !evt.altKey) {
      var tag = (evt.target && evt.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') { return; }
      if ($('noteDialog').open || ($('datasetDialog') && $('datasetDialog').open)) { return; }
      evt.preventDefault();
      $('resetBtn').click();
    }
  });

  /* ------------------------------------------------------------- notes */

  function noteFor(key) {
    var res = lastResult || M.evaluate({ pred: DEFAULT.pred, tau: DEFAULT.tau, conf: DEFAULT.conf });
    var a = res.activeClassResult;
    var o = res.overlap;
    var ds = DATA;
    var img = ACTIVE_IMAGE;
    var sampleNote = '真实数据：COCO val2017 图像 #' + (img.id || '—') + '（' + (img.width || '—') + '×' + (img.height || '—') +
      '）的官方标注与模型预测；本切片 ' + (ds.imageCount || 500) + ' 张图、' + M.CLASSES.length + ' 类、' +
      M.GT_COUNT + ' 个 GT、' + M.PREDICTIONS.length + ' 条预测（' + ds.model + '）。各真实类别的 GT / 预测数可以不同，页面没有补成整齐的假数字。';
    var iouNumbers = 'IoU = ∩ / (GT + Pred − ∩)\n    = ' + fmt(o.inter, 1) + ' / (' + fmt(o.gtArea, 1) +
      ' + ' + fmt(o.predArea, 1) + ' − ' + fmt(o.inter, 1) + ')\n    = ' + fmt(o.iou, 4);
    var mapFormula = 'mAP@0.50 = (' + res.classes.map(function (c) { return fmt(c.ap, 3); }).join(' + ') + ') / ' + res.classes.length +
      '\n       = ' + fmt(res.map, 3);
    var classCounts = res.classes.map(function (c) { return c.label + ' ' + c.gtCount + ' GT / ' + c.predictions.length + ' 条预测'; }).join('；');
    var notes = {
      geometry: {
        eyebrow: '01 / GEOMETRY',
        title: '真实照片上，两个框怎样相交',
        body: '<p>真值框 GT 来自 COCO 官方标注，预测框来自 Faster R-CNN 的模型输出。两者重叠的区域叫<span class="note-em">交集 ∩</span>；两个框一共覆盖到的区域叫<span class="note-em">并集 ∪</span>。</p>' +
          '<code class="note-formula">∩ = overlap area\n∪ = GT + Pred − ∩\nIoU = ∩ / ∪</code>' +
          '<p>画布把真实图片等比放进 0–100 网格，所以面积数字是网格面积 u²，不是原图像素；右下角手柄以左上角为锚点改变预测框宽高。底图只帮助定位，IoU 的计算只使用两个矩形。</p>' +
          '<p class="note-sample">' + sampleNote + '</p>'
      },
      iou: {
        eyebrow: '02 / OVERLAP → IoU',
        title: 'IoU 是交叠面积占并集的比例',
        body: '<p>先把面积拆成三块：只有 GT 的 <span class="note-em">gtOnly</span>、共同命中的 <span class="note-em">∩</span>、只有预测的 <span class="note-em">predOnly</span>。它们拼起来正好是并集。</p>' +
          '<code class="note-formula">' + iouNumbers + '</code>' +
          '<p>IoU 不看类别、不看置信度，只回答“这两个框贴得有多近”。在真实检测里，一个预测还会和同图同类的多个 GT 比较；本页按分数顺序一对一贪心匹配，同一个 GT 只能回答一个预测。</p>'
      },
      tau: {
        eyebrow: '03 / THRESHOLD',
        title: 'τ 把连续的 IoU 变成离散的 TP / FP',
        body: '<p>一个预测到底算不算命中？先定一条门槛 τ，再做一次比较：<span class="note-em">best IoU ≥ τ</span> 记命中，否则记 FP。</p>' +
          '<code class="note-formula">hit = best IoU ≥ τ\nTP = 命中且被采纳\nFP = 未命中且被采纳\nFN = 该类的 GT − TP</code>' +
          '<p>τ 从 0.30 调到 0.90，同一个框会在命中与未命中之间翻面；每一类都会重新匹配、重算 PR / AP，mAP 也随之变化。因此 τ 不是只影响活框的“开关”，而是改变整套评测口径。</p>'
      },
      score: {
        eyebrow: '04 / SCORECARD',
        title: 'TP / FP / FN 是成绩单的三块积木',
        body: '<p>置信度门槛 c 决定哪些预测被<span class="note-em">采纳</span>。在采纳的预测里，命中是 TP、误报是 FP；没被任何预测匹配上的 GT 是 FN。</p>' +
          '<code class="note-formula">P = TP / (TP + FP)  报得准\nR = TP / (TP + FN)  找得全\nF1 = 2PR / (P + R)  两端平衡</code>' +
          '<p>c 只移动当前工作点，不改变 AP：AP 的曲线本来就把所有 c 扫过一遍。所以拉动 c 时，P/R/F1 会动，AP 和 mAP 不动。</p>' +
          '<p class="note-sample">' + sampleNote + '<br>当前各类：' + classCounts + '。</p>'
      },
      pr: {
        eyebrow: '05 / PR → AP',
        title: 'AP 是 PR 曲线下的面积',
        body: '<p>把当前类（' + a.label + '）的全部 ' + a.predictions.length + ' 条预测按置信度从高到低排队；每放行一条，就得到一个新的 (Recall, Precision) 点。把点连成包络曲线，<span class="note-em">AP</span> 就是这条曲线下的<span class="note-em">面积</span>。</p>' +
          '<code class="note-formula">P_interp(r) = max P(r′),  r′ ≥ r\nAP = Σ (Rₙ − Rₙ₋₁) · Pₙ</code>' +
          '<p>本页使用 VOC 全点插值：某个召回率处的精度，取所有不低于该召回率处的最大精度；积分到实际观测到的最大召回。图中其他类曲线变淡只是视觉选中，不是丢弃。</p>' +
          '<p>十字准星是当前置信度门槛 c 的工作点；拖动 c 时准星移动，但 AP 面积保持不变。真实图像中每类 GT 数不同，所以每类 Recall 的分母不同，不能把 IoU 直接平均成 AP。</p>' +
          '<p class="note-sample">当前 ' + a.label + ' 类：' + a.gtCount + ' 个 GT、' + a.predictions.length + ' 条真实模型预测。AP 衡量的是整条排序曲线，单阈值下的一个点不能代表它。</p>'
      },
      map: {
        eyebrow: '06 / MEAN',
        title: 'mAP 是各类 AP 的算术平均',
        body: '<p>本页 8 个真实类别各有一条 PR 曲线、各有一个 AP。把它们相加再除以 ' + res.classes.length + '，就得到 <span class="note-em">mAP@0.50</span> 的当前教学值 ' + fmt(res.map, 3) + '。</p>' +
          '<code class="note-formula">' + mapFormula + '</code>' +
          '<p>平均线是 ' + res.classes.length + ' 类的共同基准。当前类是' + a.label + '；拖动预测框会先改变它的 IoU 与匹配，再重算 AP，最后带动 mAP。</p>' +
          '<p>注意：06 的 ' + res.classes.length + ' 根柱是各类 AP，不是 IoU；这里的 mAP@0.50 只表示各类都在同一个 τ = 0.50 下计算后再算术平均。真实 COCO 主指标 mAP@[.50:.95] 会在 .50 到 .95 十个 IoU 阈值上各算一次再平均，本站只有一个 τ 滑块，展示的是单阈值 VOC 全点教学版，不是官方榜单分数。</p>'
      }
    };
    return notes[key] || null;
  }

  var dialog = $('noteDialog');
  var lastNoteTrigger = null;

  function openNote(key) {
    var note = noteFor(key);
    if (!note || !dialog) { return; }
    $('noteEyebrow').textContent = note.eyebrow;
    $('noteTitle').textContent = note.title;
    $('noteBody').innerHTML = note.body;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) { dialog.showModal(); }
    } else {
      dialog.setAttribute('open', '');
    }
    var close = $('noteClose');
    if (close) { close.focus(); }
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-note]'), function (btn) {
    btn.addEventListener('click', function () {
      lastNoteTrigger = btn;
      openNote(btn.getAttribute('data-note'));
    });
  });
  $('noteClose').addEventListener('click', function () { dialog.close(); });
  dialog.addEventListener('close', function () {
    if (lastNoteTrigger && document.contains(lastNoteTrigger)) { lastNoteTrigger.focus(); }
  });
  dialog.addEventListener('click', function (evt) {
    if (evt.target === dialog) { dialog.close(); }
  });
  dialog.addEventListener('cancel', function (evt) {
    /* Escape is handled natively by <dialog>; this listener only exists so
       closing never propagates into the canvas keyboard handler. */
    evt.stopPropagation();
  });
  dialog.addEventListener('keydown', function (evt) {
    if (evt.key !== 'Tab') { return; }
    var focusables = Array.prototype.slice.call(dialog.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter(function (el) { return el.offsetParent !== null; });
    if (!focusables.length) { return; }
    var first = focusables[0];
    var last = focusables[focusables.length - 1];
    var active = document.activeElement;
    if (evt.shiftKey) {
      if (active === first || !dialog.contains(active) || active === dialog) {
        evt.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialog.contains(active) || active === dialog) {
      evt.preventDefault();
      first.focus();
    }
  });

  /* ------------------------------------------------------ real data card */

  var datasetDialog = $('datasetDialog');
  var lastDatasetTrigger = null;

  function datasetCardHtml() {
    var ds = DATA || {};
    var img = ACTIVE_IMAGE || {};
    var res = lastResult || M.evaluate({ pred: DEFAULT.pred, tau: DEFAULT.tau, conf: DEFAULT.conf });
    var counts = res.classes.map(function (c) {
      return '<span><b>' + c.label + '</b> ' + c.gtCount + ' GT / ' + c.predictions.length + ' 预测</span>';
    }).join('');
    var imageId = img.id == null ? '—' : img.id;
    var links = [
      '<a href="https://cocodataset.org/#download" target="_blank" rel="noopener">COCO 数据集下载与许可</a>',
      '<a href="https://cocodataset.org/#explore?id=' + encodeURIComponent(imageId) + '" target="_blank" rel="noopener">在 COCO 查看当前图像 #' + imageId + '</a>',
      '<a href="https://pytorch.org/vision/stable/models/generated/torchvision.models.detection.fasterrcnn_resnet50_fpn_v2.html" target="_blank" rel="noopener">torchvision 模型与官方权重</a>'
    ].join('');
    return [
      '<p class="ds-lead">这不是为教学编造的数字。这里直接使用 <b>COCO val2017 的真实图片与官方标注</b>，再用 <b>Faster R-CNN</b> 跑出真实预测；IoU、TP / FP / FN、PR、AP 和 mAP 都由这些结果现场计算。</p>',
      '<div class="ds-stats">' +
        '<div class="ds-stat"><b>' + (ds.imageCount || '—') + '</b><span>真实图像</span></div>' +
        '<div class="ds-stat"><b>' + M.CLASSES.length + '</b><span>检测类别</span></div>' +
        '<div class="ds-stat"><b>' + M.GT_COUNT + '</b><span>官方 GT</span></div>' +
        '<div class="ds-stat"><b>' + M.PREDICTIONS.length + '</b><span>模型预测</span></div>' +
      '</div>',
      '<section class="ds-section"><h3>DATA / 数据从哪里来</h3><dl class="ds-kv">' +
        '<div><dt>官方数据集</dt><dd>COCO val2017（验证集）：全量 5,000 张图像、36,781 个实例框、80 类。官方全量数字只在数据卡展示，不送入本站交互计算。</dd></div>' +
        '<div><dt>固定切片</dt><dd>按 image_id 升序取前 <b>' + (ds.imageCount || 500) + '</b> 张图，保留 8 个常见类别（' + M.CLASSES.map(function (c) { return c.label; }).join('、') + '）。规则与分数、指标和模型表现无关；跳过 iscrowd=1 的 crowd 标注。</dd></div>' +
        '<div><dt>真实模型</dt><dd>torchvision <code>fasterrcnn_resnet50_fpn_v2</code> 的官方 COCO 预训练权重，CPU 推理。每图最多 100 个候选；model score_thresh 0.05，NMS IoU 0.5，框坐标显示保留 0.1 像素、分数保留 0.01 概率单位。</dd></div>' +
        '<div><dt>没有补数</dt><dd>不按指标挑图、不改分数、不补框。各图与各类的 GT 数、预测数可以不同：' + counts + '。</dd></div>' +
        '<div><dt>当前示例</dt><dd>COCO val2017 图像 <b>#' + imageId + '</b>（' + (img.width || '—') + ' × ' + (img.height || '—') + ' px）。为便于看清两个框，示例从真实结果中优先挑选 IoU 约 0.55–0.75 的人 / 车目标；只用于取景，原始框与分数没有改动。</dd></div>' +
        '<div><dt>可追溯</dt><dd>标注 <code>' + (ds.annotationFile || 'instances_val2017.json') + '</code>' + (ds.annotationSha256 ? ' · SHA-256 <code>' + ds.annotationSha256 + '</code>' : '') + (ds.weightsSha256 ? '<br>权重 SHA-256 <code>' + ds.weightsSha256 + '</code>' : '') + (ds.generatedAt ? '<br>切片生成于 ' + ds.generatedAt : '') + '</dd></div>' +
      '</dl></section>',
      '<section class="ds-section"><h3>READ / 读这些数字时记住</h3>' +
        '<p>这是固定子集上的教学评估，不是 COCO 官方排行榜。IoU 运算与拖拽手柄在归一化网格中进行；真实照片只是等比例背景。IoU、τ、c 的因果链与原站一致：<b>移动框改 IoU；移动 τ 改整套命中与 AP；移动 c 只改当前工作点。</b></p>' +
        '<p>AP 是 VOC 全点插值曲线下的面积，Recall 分母是当前类的实际 GT 数；mAP@0.50 是 8 类 AP 的算术平均。官方 COCO 主指标 mAP@[.50:.95] 会在 10 个 IoU 阈值上分别评估再平均，本站只有一个 τ 滑块，明确不冒用那个榜单口径。</p>' +
      '</section>',
      '<div class="ds-links">' + links + '</div>'
    ].join('');
  }

  function openDataset() {
    if (!datasetDialog) { return; }
    $('datasetBody').innerHTML = datasetCardHtml();
    if (typeof datasetDialog.showModal === 'function') {
      if (!datasetDialog.open) { datasetDialog.showModal(); }
    } else {
      datasetDialog.setAttribute('open', '');
    }
    var close = $('datasetClose');
    if (close) { close.focus(); }
  }

  if (datasetDialog) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-dataset-open]'), function (btn) {
      btn.addEventListener('click', function () {
        lastDatasetTrigger = btn;
        openDataset();
      });
    });
    $('datasetClose').addEventListener('click', function () { datasetDialog.close(); });
    datasetDialog.addEventListener('close', function () {
      if (lastDatasetTrigger && document.contains(lastDatasetTrigger)) { lastDatasetTrigger.focus(); }
    });
    datasetDialog.addEventListener('click', function (evt) {
      if (evt.target === datasetDialog) { datasetDialog.close(); }
    });
    datasetDialog.addEventListener('cancel', function (evt) {
      evt.stopPropagation();
    });
    datasetDialog.addEventListener('keydown', function (evt) {
      if (evt.key !== 'Tab') { return; }
      var focusables = Array.prototype.slice.call(datasetDialog.querySelectorAll(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter(function (el) { return el.offsetParent !== null; });
      if (!focusables.length) { return; }
      var first = focusables[0];
      var last = focusables[focusables.length - 1];
      var active = document.activeElement;
      if (evt.shiftKey) {
        if (active === first || !datasetDialog.contains(active) || active === datasetDialog) {
          evt.preventDefault();
          last.focus();
        }
      } else if (active === last || !datasetDialog.contains(active) || active === datasetDialog) {
        evt.preventDefault();
        first.focus();
      }
    });
  }

  /* --------------------------------------------------------- stage tabs */

  var stageButtons = Array.prototype.slice.call(document.querySelectorAll('#stageTabs [data-stage]'));
  var stagePanels = Array.prototype.slice.call(document.querySelectorAll('[data-stage-panel]'));

  function setStage(stage) {
    $('app').setAttribute('data-stage', String(stage));
    stagePanels.forEach(function (panel) {
      panel.classList.toggle('is-stage-active', panel.getAttribute('data-stage-panel') === String(stage));
    });
    stageButtons.forEach(function (btn) {
      var on = btn.getAttribute('data-stage') === String(stage);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    });
    requestAnimationFrame(function () { positionMapAverage(true); });
  }

  stageButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      setStage(Number(btn.getAttribute('data-stage')));
    });
  });
  var stageStrip = document.querySelector('#stageTabs .stage-strip');
  if (stageStrip) {
    stageStrip.addEventListener('keydown', function (evt) {
      var current = stageButtons.indexOf(document.activeElement);
      if (current < 0) { return; }
      var next = null;
      if (evt.key === 'ArrowRight') { next = (current + 1) % stageButtons.length; }
      else if (evt.key === 'ArrowLeft') { next = (current - 1 + stageButtons.length) % stageButtons.length; }
      else if (evt.key === 'Home') { next = 0; }
      else if (evt.key === 'End') { next = stageButtons.length - 1; }
      if (next === null) { return; }
      evt.preventDefault();
      setStage(Number(stageButtons[next].getAttribute('data-stage')));
      stageButtons[next].focus();
    });
  }

  window.addEventListener('resize', function () {
    requestAnimationFrame(function () { positionMapAverage(true); });
  });

  /* Input modality: programmatic focus after a pointer drag should not
     paint a focus ring; the next key press restores keyboard focus styling. */
  window.addEventListener('pointerdown', function () {
    document.documentElement.classList.add('is-pointer-mode');
  }, true);
  window.addEventListener('keydown', function () {
    document.documentElement.classList.remove('is-pointer-mode');
  }, true);

  /* ------------------------------------------------------------- boot */

  function boot() {
    buildConfidenceStrip();
    buildPRLegend();
    buildMapBars();
    if (typeof ResizeObserver === 'function') {
      var mapObserver = new ResizeObserver(function () {
        mapGeom = null;
        positionMapAverage(false);
      });
      mapObserver.observe($('mapBars'));
      var mapTrack = document.querySelector('#mapBars .map-track');
      if (mapTrack) { mapObserver.observe(mapTrack); }
    }
    bindConfidenceLens();
    setStage(1);
    render('init', { silent: true });
    positionMapAverage(true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
