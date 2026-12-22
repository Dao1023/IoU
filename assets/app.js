/* =========================================================================
   CV METRICS LAB — page interactions
   Plain browser script (no modules, no dependencies). Works from file://.
   ========================================================================= */
(function () {
  'use strict';

  var M = window.CVMetrics;
  if (!M || typeof document === 'undefined') { return; }

  var $ = function (id) { return document.getElementById(id); };
  var clamp = M.clamp;

  function setText(id, value) {
    var el = $(id);
    if (el) { el.textContent = String(value); }
  }

  function round(n, digits) {
    var p = Math.pow(10, digits || 0);
    return Math.round(n * p) / p;
  }

  function sameRect(a, b) {
    return Math.abs(a.x - b.x) < 0.01 &&
      Math.abs(a.y - b.y) < 0.01 &&
      Math.abs(a.w - b.w) < 0.01 &&
      Math.abs(a.h - b.h) < 0.01;
  }

  /* ------------------------------------------------------------- header */

  var progressBar = $('progressBar');
  var ticking = false;

  function updateProgress() {
    var doc = document.documentElement;
    var max = doc.scrollHeight - window.innerHeight;
    var ratio = max > 0 ? clamp(window.scrollY / max, 0, 1) : 0;
    if (progressBar) {
      progressBar.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
    }
    ticking = false;
  }

  function requestProgress() {
    if (ticking) { return; }
    ticking = true;
    window.requestAnimationFrame(updateProgress);
  }

  window.addEventListener('scroll', requestProgress, { passive: true });
  window.addEventListener('resize', requestProgress);
  updateProgress();

  var navLinks = Array.prototype.slice.call(document.querySelectorAll('.site-nav a'));
  var sections = navLinks.map(function (link) {
    return document.querySelector(link.getAttribute('href'));
  }).filter(Boolean);

  if ('IntersectionObserver' in window) {
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) { return; }
        navLinks.forEach(function (link) {
          var active = link.getAttribute('href') === '#' + entry.target.id;
          link.classList.toggle('is-active', active);
          if (active) {
            link.setAttribute('aria-current', 'true');
          } else {
            link.removeAttribute('aria-current');
          }
        });
      });
    }, { rootMargin: '-25% 0px -60% 0px', threshold: 0 });

    sections.forEach(function (section) { spy.observe(section); });
  }

  /* --------------------------------------------------------- IoU  lab */

  var iouState = {
    gt: { x: M.GT_DEFAULT.x, y: M.GT_DEFAULT.y, w: M.GT_DEFAULT.w, h: M.GT_DEFAULT.h },
    pred: { x: M.PRED_DEFAULT.x, y: M.PRED_DEFAULT.y, w: M.PRED_DEFAULT.w, h: M.PRED_DEFAULT.h },
    active: 'pred',
    threshold: 0.5
  };

  var iouSvg = $('iouCanvas');
  var gtBox = $('gtBox');
  var predBox = $('predBox');
  var gtHandle = $('gtHandle');
  var predHandle = $('predHandle');
  var interRect = $('interRect');
  var iouDecision = $('iouDecision');
  var iouLive = $('iouLive');
  var iouLiveTimer = null;
  var dragState = null;

  function applyRect(el, rect) {
    el.setAttribute('x', rect.x);
    el.setAttribute('y', rect.y);
    el.setAttribute('width', rect.w);
    el.setAttribute('height', rect.h);
  }

  function applyHandle(el, rect) {
    el.setAttribute('x', rect.x + rect.w - 3.6);
    el.setAttribute('y', rect.y + rect.h - 3.6);
  }

  function syncActiveBox() {
    document.querySelectorAll('.box-switch button').forEach(function (button) {
      var active = button.getAttribute('data-box-select') === iouState.active;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    if (gtBox) { gtBox.classList.toggle('is-selected', iouState.active === 'gt'); }
    if (predBox) { predBox.classList.toggle('is-selected', iouState.active === 'pred'); }
  }

  function setActiveBox(key) {
    iouState.active = key === 'gt' ? 'gt' : 'pred';
    syncActiveBox();
  }

  function announceIou(metrics, decision) {
    window.clearTimeout(iouLiveTimer);
    iouLiveTimer = window.setTimeout(function () {
      if (!iouLive) { return; }
      iouLive.textContent = 'IoU ' + metrics.iou.toFixed(2) +
        '，Precision ' + metrics.precision.toFixed(2) +
        '，Recall ' + metrics.recall.toFixed(2) +
        '，F1 ' + metrics.f1.toFixed(2) +
        '，判定为 ' + decision.verdict + '。';
    }, 120);
  }

  function renderIou(announce) {
    var metrics = M.computeIoU(iouState.gt, iouState.pred);
    var decision = M.evaluateIou(metrics.iou, iouState.threshold);

    applyRect(gtBox, iouState.gt);
    applyRect(predBox, iouState.pred);
    applyHandle(gtHandle, iouState.gt);
    applyHandle(predHandle, iouState.pred);

    if (metrics.inter > 0) {
      var ix = Math.max(iouState.gt.x, iouState.pred.x);
      var iy = Math.max(iouState.gt.y, iouState.pred.y);
      var ix2 = Math.min(iouState.gt.x + iouState.gt.w, iouState.pred.x + iouState.pred.w);
      var iy2 = Math.min(iouState.gt.y + iouState.gt.h, iouState.pred.y + iouState.pred.h);
      interRect.removeAttribute('hidden');
      interRect.setAttribute('x', ix);
      interRect.setAttribute('y', iy);
      interRect.setAttribute('width', Math.max(0, ix2 - ix));
      interRect.setAttribute('height', Math.max(0, iy2 - iy));
    } else {
      interRect.setAttribute('width', 0);
      interRect.setAttribute('height', 0);
    }

    setText('iouValue', metrics.iou.toFixed(2));
    setText('iouFormula', '交 ' + Math.round(metrics.inter) + ' ÷ 并 ' +
      Math.round(metrics.union) + ' = ' + metrics.iou.toFixed(4));
    setText('iouP', metrics.precision.toFixed(2));
    setText('iouR', metrics.recall.toFixed(2));
    setText('iouF1', metrics.f1.toFixed(2));
    setText('ledgerTP', Math.round(metrics.tp));
    setText('ledgerFP', Math.round(metrics.fp));
    setText('ledgerFN', Math.round(metrics.fn));
    setText('ledgerTN', Math.round(metrics.tn));
    setText('diceValue', metrics.dice.toFixed(2));

    var fill = $('iouMeterFill');
    var mark = $('iouMeterMark');
    if (fill) { fill.style.width = (metrics.iou * 100).toFixed(2) + '%'; }
    if (mark) { mark.style.left = (iouState.threshold * 100).toFixed(2) + '%'; }

    var meter = document.querySelector('.meter');
    if (meter) {
      meter.setAttribute('aria-label', 'IoU ' + metrics.iou.toFixed(2) +
        '，判定阈值 ' + iouState.threshold.toFixed(2));
    }

    if (iouDecision) {
      iouDecision.classList.toggle('is-tp', decision.pass);
      iouDecision.classList.toggle('is-fp', !decision.pass);
      iouDecision.lastElementChild.textContent = decision.text;
    }

    var matchedPreset = null;
    M.PRESETS.forEach(function (preset) {
      if (sameRect(preset.pred, iouState.pred)) { matchedPreset = preset.id; }
    });
    document.querySelectorAll('.preset').forEach(function (button) {
      button.setAttribute('aria-pressed',
        button.getAttribute('data-preset') === matchedPreset ? 'true' : 'false');
    });

    if (announce) { announceIou(metrics, decision); }
  }

  function svgPoint(event) {
    if (!iouSvg || !iouSvg.getScreenCTM) { return null; }
    var point = iouSvg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    var matrix = iouSvg.getScreenCTM();
    if (!matrix) { return null; }
    return point.matrixTransform(matrix.inverse());
  }

  function beginDrag(event, key, mode) {
    if (event.pointerType === 'mouse' && event.button !== 0) { return; }
    var p = svgPoint(event);
    if (!p) { return; }
    event.preventDefault();
    setActiveBox(key);
    dragState = {
      key: key,
      mode: mode,
      pointerId: event.pointerId,
      startX: p.x,
      startY: p.y,
      origin: {
        x: iouState[key].x,
        y: iouState[key].y,
        w: iouState[key].w,
        h: iouState[key].h
      }
    };
    if (iouSvg.setPointerCapture) {
      iouSvg.setPointerCapture(event.pointerId);
    }
    if (iouSvg.focus) {
      try { iouSvg.focus({ preventScroll: true }); } catch (err) { iouSvg.focus(); }
    }
  }

  function onPointerMove(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) { return; }
    var p = svgPoint(event);
    if (!p) { return; }
    var origin = dragState.origin;
    var box = iouState[dragState.key];

    if (dragState.mode === 'move') {
      box.x = clamp(round(origin.x + p.x - dragState.startX), 0, 100 - origin.w);
      box.y = clamp(round(origin.y + p.y - dragState.startY), 0, 100 - origin.h);
    } else {
      box.w = clamp(round(p.x - origin.x), 6, 100 - origin.x);
      box.h = clamp(round(p.y - origin.y), 6, 100 - origin.y);
    }
    renderIou(false);
  }

  function endDrag(event) {
    if (!dragState) { return; }
    if (event && event.pointerId !== dragState.pointerId) { return; }
    if (iouSvg.releasePointerCapture && event) {
      try { iouSvg.releasePointerCapture(event.pointerId); } catch (err) { /* already released */ }
    }
    dragState = null;
    renderIou(true);
  }

  if (iouSvg) {
    gtBox.addEventListener('pointerdown', function (event) { beginDrag(event, 'gt', 'move'); });
    predBox.addEventListener('pointerdown', function (event) { beginDrag(event, 'pred', 'move'); });
    gtHandle.addEventListener('pointerdown', function (event) { beginDrag(event, 'gt', 'resize'); });
    predHandle.addEventListener('pointerdown', function (event) { beginDrag(event, 'pred', 'resize'); });
    iouSvg.addEventListener('pointermove', onPointerMove);
    iouSvg.addEventListener('pointerup', endDrag);
    iouSvg.addEventListener('pointercancel', endDrag);

    iouSvg.addEventListener('keydown', function (event) {
      var arrows = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
      if (arrows.indexOf(event.key) === -1) { return; }
      event.preventDefault();
      var step = event.shiftKey ? 5 : 1;
      var box = iouState[iouState.active];
      if (event.key === 'ArrowLeft') { box.x = clamp(box.x - step, 0, 100 - box.w); }
      if (event.key === 'ArrowRight') { box.x = clamp(box.x + step, 0, 100 - box.w); }
      if (event.key === 'ArrowUp') { box.y = clamp(box.y - step, 0, 100 - box.h); }
      if (event.key === 'ArrowDown') { box.y = clamp(box.y + step, 0, 100 - box.h); }
      renderIou(true);
    });
  }

  document.querySelectorAll('.box-switch button').forEach(function (button) {
    button.addEventListener('click', function () {
      setActiveBox(button.getAttribute('data-box-select'));
      if (iouSvg && iouSvg.focus) {
        try { iouSvg.focus({ preventScroll: true }); } catch (err) { iouSvg.focus(); }
      }
    });
  });

  document.querySelectorAll('.preset').forEach(function (button) {
    button.addEventListener('click', function () {
      var id = button.getAttribute('data-preset');
      var preset = M.PRESETS.filter(function (row) { return row.id === id; })[0];
      if (!preset) { return; }
      iouState.pred = {
        x: preset.pred.x,
        y: preset.pred.y,
        w: preset.pred.w,
        h: preset.pred.h
      };
      setActiveBox('pred');
      renderIou(true);
    });
  });

  var iouThreshold = $('iouThreshold');
  if (iouThreshold) {
    iouThreshold.style.setProperty('--fill',
      ((Number(iouThreshold.value) - 5) / (95 - 5) * 100) + '%');
    iouThreshold.addEventListener('input', function () {
      iouState.threshold = Number(iouThreshold.value) / 100;
      iouThreshold.style.setProperty('--fill',
        ((Number(iouThreshold.value) - 5) / (95 - 5) * 100) + '%');
      setText('iouThresholdOut', iouState.threshold.toFixed(2));
      iouThreshold.setAttribute('aria-valuetext', 'IoU 阈值 ' + iouState.threshold.toFixed(2));
      renderIou(false);
    });
    iouThreshold.setAttribute('aria-valuetext', 'IoU 阈值 0.50');
  }

  syncActiveBox();
  renderIou(false);

  /* ---------------------------------------------------------- PR lab */

  var prThresholdValue = 50;
  var prThreshold = $('prThreshold');
  var confidenceStrip = $('confidenceStrip');
  var scanBtn = $('scanBtn');
  var scanBtnText = $('scanBtnText');
  var prLive = $('prLive');
  var prLiveTimer = null;
  var predEls = [];
  var scanFrame = null;
  var scanValue = 0;
  var scanDirection = 1;
  var scanLastTime = 0;

  function buildConfidenceStrip() {
    if (!confidenceStrip) { return; }
    confidenceStrip.innerHTML = M.PREDICTIONS.map(function (p, index) {
      return '<div class="pred' + (p.hit ? '' : ' is-miss') + '" role="img" ' +
        'aria-label="第 ' + (index + 1) + ' 条预测，置信度 ' + p.score +
        '，' + (p.hit ? '正确命中' : '误报') + '">' +
        '<span class="pred-bar-wrap"><span class="pred-bar" style="--h:' + p.score + '%">' +
        '<span class="pred-mark" aria-hidden="true">' + (p.hit ? '✓' : '✗') + '</span>' +
        '</span></span>' +
        '<span class="pred-score">' + p.score + '</span>' +
        '</div>';
    }).join('');
    predEls = Array.prototype.slice.call(confidenceStrip.querySelectorAll('.pred'));
  }

  function renderPRChart(metrics) {
    var svg = $('prChart');
    if (!svg) { return; }

    var data = M.prCurve();
    var L = 13;
    var R = 94;
    var T = 9;
    var B = 84;

    function xScale(r) { return L + r * (R - L); }
    function yScale(p) { return B - p * (B - T); }

    var grid = '';
    var tickValues = [0, 0.2, 0.4, 0.6, 0.8, 1];
    tickValues.forEach(function (v) {
      var x = xScale(v);
      var y = yScale(v);
      grid += '<line class="chart-grid" x1="' + x + '" y1="' + T +
        '" x2="' + x + '" y2="' + B + '"></line>';
      grid += '<line class="chart-grid" x1="' + L + '" y1="' + y +
        '" x2="' + R + '" y2="' + y + '"></line>';
    });

    var ticks = '';
    [0, 0.5, 1].forEach(function (v) {
      ticks += '<text class="chart-tick" x="' + xScale(v) + '" y="' + (B + 5.4) +
        '" text-anchor="middle">' + v.toFixed(1) + '</text>';
      ticks += '<text class="chart-tick" x="' + (L - 2.6) + '" y="' + (yScale(v) + 1.1) +
        '" text-anchor="end">' + v.toFixed(1) + '</text>';
    });

    var maxPrecision = data.raw.reduce(function (m, point) {
      return Math.max(m, point.precision);
    }, 0);

    var recalls = [];
    data.raw.forEach(function (point) {
      if (recalls.indexOf(point.recall) === -1) { recalls.push(point.recall); }
    });
    recalls.sort(function (a, b) { return a - b; });

    var path = 'M ' + xScale(0).toFixed(2) + ' ' + yScale(maxPrecision).toFixed(2);
    var currentPrecision = maxPrecision;

    recalls.forEach(function (r) {
      path += ' H ' + xScale(r).toFixed(2);
      var nextPrecision = null;
      data.raw.forEach(function (point) {
        if (point.recall > r + 1e-9) {
          nextPrecision = Math.max(nextPrecision === null ? 0 : nextPrecision, point.precision);
        }
      });
      if (nextPrecision !== null) {
        path += ' V ' + yScale(nextPrecision).toFixed(2);
        currentPrecision = nextPrecision;
      }
    });

    var areaPath = path +
      ' L ' + xScale(1).toFixed(2) + ' ' + yScale(0).toFixed(2) +
      ' L ' + xScale(0).toFixed(2) + ' ' + yScale(0).toFixed(2) + ' Z';

    var rawDots = data.raw.map(function (point) {
      return '<circle class="chart-point" cx="' + xScale(point.recall).toFixed(2) +
        '" cy="' + yScale(point.precision).toFixed(2) + '" r="0.7"></circle>';
    }).join('');

    var currentX = xScale(metrics.recall);
    var currentY = yScale(metrics.precision);
    var currentMarkup =
      '<line class="chart-current-line" x1="' + currentX.toFixed(2) + '" y1="' + currentY.toFixed(2) +
      '" x2="' + currentX.toFixed(2) + '" y2="' + yScale(0).toFixed(2) + '"></line>' +
      '<line class="chart-current-line" x1="' + currentX.toFixed(2) + '" y1="' + currentY.toFixed(2) +
      '" x2="' + xScale(0).toFixed(2) + '" y2="' + currentY.toFixed(2) + '"></line>' +
      '<circle class="chart-current" cx="' + currentX.toFixed(2) + '" cy="' + currentY.toFixed(2) +
      '" r="1.7"></circle>';

    svg.innerHTML =
      '<title>Precision-Recall 曲线</title>' +
      '<desc>横轴 Recall，纵轴 Precision。当前阈值 ' + metrics.threshold +
      '，已采纳 ' + metrics.k + ' 条预测，P ' + metrics.precision.toFixed(4) +
      '，R ' + metrics.recall.toFixed(4) + '。全点插值 AP 0.78。</desc>' +
      '<rect x="' + L + '" y="' + T + '" width="' + (R - L) + '" height="' + (B - T) +
      '" fill="rgba(217,255,67,.10)"></rect>' +
      grid + ticks +
      '<line class="chart-axis" x1="' + L + '" y1="' + B + '" x2="' + R + '" y2="' + B + '"></line>' +
      '<line class="chart-axis" x1="' + L + '" y1="' + T + '" x2="' + L + '" y2="' + B + '"></line>' +
      '<path class="chart-area" d="' + areaPath + '"></path>' +
      '<path class="chart-curve" d="' + path + '"></path>' +
      rawDots + currentMarkup +
      '<text class="chart-axis-title" x="' + ((L + R) / 2) + '" y="96">Recall →</text>' +
      '<text class="chart-axis-title" x="4.5" y="' + ((T + B) / 2) +
      '" transform="rotate(-90 4.5 ' + ((T + B) / 2) + ')" text-anchor="middle">Precision ↑</text>';

    svg.setAttribute('aria-label', 'Precision-Recall 曲线。当前阈值 ' + metrics.threshold +
      '，Precision ' + metrics.precision.toFixed(4) + '，Recall ' +
      metrics.recall.toFixed(4) + '，全点插值 AP 0.78。');
  }

  function announcePR(metrics) {
    window.clearTimeout(prLiveTimer);
    prLiveTimer = window.setTimeout(function () {
      if (!prLive) { return; }
      prLive.textContent = '阈值 ' + metrics.threshold +
        '，已采纳 ' + metrics.k + ' 条，TP ' + metrics.tp +
        '，FP ' + metrics.fp + '，FN ' + metrics.fn +
        '，Precision ' + metrics.precision.toFixed(4) +
        '，Recall ' + metrics.recall.toFixed(4) +
        '，F1 ' + metrics.f1.toFixed(4) + '。';
    }, 180);
  }

  function renderPR(announce) {
    var metrics = M.computeAtThreshold(prThresholdValue);

    setText('prP', metrics.precision.toFixed(4));
    setText('prR', metrics.recall.toFixed(4));
    setText('prF1', metrics.f1.toFixed(4));
    setText('prTP', metrics.tp);
    setText('prFP', metrics.fp);
    setText('prFN', metrics.fn);
    setText('prK', metrics.k);
    setText('prThresholdOut', metrics.threshold);
    setText('prFormulaThreshold', metrics.threshold);

    if (prThreshold) {
      prThreshold.value = String(metrics.threshold);
      prThreshold.style.setProperty('--fill', metrics.threshold + '%');
      prThreshold.setAttribute('aria-valuetext',
        '置信度阈值 ' + metrics.threshold + '，已采纳 ' + metrics.k + ' 条预测');
    }

    metrics.predictions.forEach(function (prediction, index) {
      var el = predEls[index];
      if (!el) { return; }
      el.classList.toggle('is-lit', prediction.adopted);
      el.classList.toggle('is-miss', !prediction.hit);
      var label = '第 ' + (index + 1) + ' 条预测，置信度 ' + prediction.score +
        '，' + (prediction.hit ? '正确命中' : '误报') +
        '，' + (prediction.adopted ? '已采纳' : '未达阈值');
      el.setAttribute('aria-label', label);
    });

    var line = $('confThresholdLine');
    if (line) {
      line.style.setProperty('--thr-px', (metrics.threshold / 100 * 128).toFixed(2) + 'px');
      line.style.setProperty('--thr-mobile-px', (metrics.threshold / 100 * 110).toFixed(2) + 'px');
    }
    setText('confThresholdLabel', '阈值 ' + metrics.threshold);

    renderPRChart(metrics);
    setText('prChartNote', '当前阈值 ' + metrics.threshold +
      ' · P ' + metrics.precision.toFixed(4) +
      ' / R ' + metrics.recall.toFixed(4) +
      ' · 全点插值 AP = ' + M.computeAP().toFixed(4));

    if (announce) { announcePR(metrics); }
  }

  function stopScan() {
    if (scanFrame !== null) {
      window.cancelAnimationFrame(scanFrame);
      scanFrame = null;
    }
    if (scanBtn) { scanBtn.setAttribute('aria-pressed', 'false'); }
    if (scanBtnText) { scanBtnText.textContent = '自动扫描阈值'; }
  }

  function scanTick(timestamp) {
    if (scanFrame === null) { return; }
    if (!scanLastTime) { scanLastTime = timestamp; }
    var delta = Math.min(64, timestamp - scanLastTime);
    scanLastTime = timestamp;
    scanValue += delta * 0.065 * scanDirection;
    if (scanValue >= 100) {
      scanValue = 100;
      scanDirection = -1;
    } else if (scanValue <= 0) {
      scanValue = 0;
      scanDirection = 1;
    }
    prThresholdValue = Math.round(scanValue);
    renderPR(false);
    scanFrame = window.requestAnimationFrame(scanTick);
  }

  function startScan() {
    if (scanFrame !== null) {
      stopScan();
      return;
    }
    scanValue = 0;
    scanDirection = 1;
    scanLastTime = 0;
    prThresholdValue = 0;
    renderPR(false);
    if (scanBtn) { scanBtn.setAttribute('aria-pressed', 'true'); }
    if (scanBtnText) { scanBtnText.textContent = '停止扫描'; }
    scanFrame = window.requestAnimationFrame(scanTick);
  }

  buildConfidenceStrip();

  if (prThreshold) {
    prThreshold.addEventListener('input', function () {
      stopScan();
      prThresholdValue = Number(prThreshold.value);
      renderPR(false);
    });
  }

  if (scanBtn) {
    scanBtn.addEventListener('click', startScan);
  }

  setText('apValue', M.computeAP().toFixed(2));
  renderPR(false);

  /* --------------------------------------------------------- mAP lab */

  var mapValue = $('mapValue');
  if (mapValue) {
    var map = M.computeMAP();
    mapValue.textContent = map.toFixed(2);
  }

  var mapFormula = $('mapFormula');
  if (mapFormula) {
    var parts = M.AP_BY_CLASS.map(function (row) { return row.ap.toFixed(2); });
    mapFormula.innerHTML = '(' + parts.join(' + ') + ') ÷ ' + parts.length +
      '<br>= ' + M.computeMAP().toFixed(2);
  }

  /* ------------------------------------------------------- glossary */

  var filterButtons = Array.prototype.slice.call(document.querySelectorAll('.filter-btn'));
  var termCards = Array.prototype.slice.call(document.querySelectorAll('.term-card'));
  var filterCount = $('filterCount');
  var filterLive = $('filterLive');
  var filterLabels = {
    all: '全部',
    detection: '检测',
    segmentation: '分割',
    classification: '分类',
    generation: '生成'
  };

  filterButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      var filter = button.getAttribute('data-filter');
      filterButtons.forEach(function (other) {
        other.setAttribute('aria-pressed', other === button ? 'true' : 'false');
      });

      var visible = 0;
      termCards.forEach(function (card) {
        var show = filter === 'all' || card.getAttribute('data-category') === filter;
        card.hidden = !show;
        if (show) { visible += 1; }
      });

      if (filterCount) {
        filterCount.textContent = visible + ' / ' + termCards.length + ' 个词条';
      }
      if (filterLive) {
        filterLive.textContent = '已筛选「' + filterLabels[filter] +
          '」分类，显示 ' + visible + ' 个词条。';
      }
    });
  });
})();
