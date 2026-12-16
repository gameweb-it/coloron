'use strict';
/* Coloron — original PewPlay rewrite.
   A ball bounces over a scrolling runway of tiles. Tap a tile to cycle it
   red triangle -> yellow star -> purple diamond; the ball must land on its
   own colour AND symbol. Colour is never the only clue: every colour has a
   shape, a pattern and a letter, and the Next squares preview landings.
   Zero-bar HUD over a fairground runway: mode panel top-left, big
   scoreboard top-centre, red fullscreen + labels/pause/sound/end
   top-right (fullscreen also in menu), tap legend bottom-left. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var COLORS = [
    { name: 'red',    letter: 'R', symbol: '▲', fill: '#ff5a4e', ink: '#fff4ec', freq: 523.25 },
    { name: 'yellow', letter: 'Y', symbol: '★', fill: '#ffc93c', ink: '#3a2a12', freq: 659.25 },
    { name: 'purple', letter: 'P', symbol: '◆', fill: '#8b5cf6', ink: '#fff4ec', freq: 783.99 }
  ];
  var MODES = {
    calm:    { label: 'Calm',    period0: 1.30, periodMin: 0.86, step: 0.004, time: 0 },
    classic: { label: 'Classic', period0: 1.02, periodMin: 0.58, step: 0.007, time: 0 },
    sprint:  { label: 'Sprint',  period0: 0.98, periodMin: 0.62, step: 0.005, time: 60 }
  };
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem('coloron:' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('coloron:' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  };
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var canvas = $('game'), ctx = canvas.getContext('2d');
  var W = 0, H = 0, DPR = 1;
  var mode = store.get('mode', 'classic'); if (!MODES[mode]) mode = 'classic';
  var muted = !!store.get('muted', false);
  var labels = store.get('labels', true) !== false;
  var screen = 'menu'; // menu | playing | paused | over
  var rng = Math.random;
  var head = -0.6;            // track position in tile units; landing k at head == k
  var nextLanding = 0;
  var tiles = {};             // index -> -1 unpainted | 0..2 colour
  var queue = [];             // colour needed at each landing index
  var score = 0, streak = 0, bestStreak = 0, landings = 0, taps = 0, correct = 0;
  var timeLeft = 0, cursor = 1, lastJudge = null, overAt = 0, endReason = '';
  var particles = [], floaters = [], pops = {}; // tile index -> pop start time
  var raf = 0, lastTs = 0, audio = null;

  function seedRng(seed) {
    var s = (seed >>> 0) || 1;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }
  function queueAt(i) {
    while (queue.length <= i) {
      var c = Math.floor(rng() * 3);
      if (queue.length && c === queue[queue.length - 1]) c = (c + 1 + Math.floor(rng() * 2)) % 3;
      queue.push(c);
    }
    return queue[i];
  }
  function tileAt(i) { if (!(i in tiles)) tiles[i] = -1; return tiles[i]; }
  function period() {
    var m = MODES[mode];
    return Math.max(m.periodMin, m.period0 - landings * m.step);
  }
  function best(m) { return store.get('best-' + m, 0) || 0; }

  /* ---------- audio (all generated) ---------- */
  function beep(freq, dur, type, vol, slide) {
    if (muted) return;
    try {
      if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      var t = audio.currentTime, o = audio.createOscillator(), g = audio.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
      g.gain.setValueAtTime(vol || 0.12, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + dur + 0.02);
    } catch (e) { /* no audio */ }
  }

  /* ---------- layout ---------- */
  function resize() {
    var r = canvas.parentElement.getBoundingClientRect();
    DPR = Math.min(2, window.devicePixelRatio || 1);
    W = Math.max(280, r.width); H = Math.max(240, r.height);
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    draw(performance.now());
  }
  function geo() {
    var tileW = Math.max(62, Math.min(150, W / 6.4));
    var tileH = Math.max(54, Math.min(112, H * 0.17));
    var ground = H * 0.86;
    return {
      tileW: tileW, tileH: tileH, ground: ground, tileTop: ground - tileH,
      ballX: W * (W < 560 ? 0.27 : 0.30),
      ballR: Math.max(24, Math.min(42, tileW * 0.34)),
      bounce: Math.max(80, Math.min(250, H * 0.36, ground - tileH - 150))
    };
  }

  /* ---------- game flow ---------- */
  function start(m, seed) {
    if (m && MODES[m]) mode = m;
    store.set('mode', mode);
    rng = (typeof seed === 'number') ? seedRng(seed) : Math.random;
    head = -0.6; nextLanding = 0; tiles = {}; queue = [];
    score = 0; streak = 0; bestStreak = 0; landings = 0; taps = 0; correct = 0;
    timeLeft = MODES[mode].time; cursor = 1; lastJudge = null; endReason = '';
    particles = []; floaters = []; pops = {};
    queueAt(12);
    tiles[0] = queue[0]; tiles[1] = queue[1]; // first two landings pre-painted: learn the rhythm
    screen = 'playing';
    $('start').classList.add('hidden');
    $('play').classList.remove('hidden');
    hideOverlay();
    syncModeButtons(); syncChrome(); syncHud(); resize();
    announce(MODES[mode].label + ' run started. Next landing: ' + describe(queue[0]) + '.');
    lastTs = performance.now();
    cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
  }
  function describe(c) { return COLORS[c].symbol + ' ' + COLORS[c].name + ' (' + COLORS[c].letter + ')'; }
  function syncChrome() {
    var inGame = screen !== 'menu';
    $('hud-mode').classList.toggle('hidden', !inGame);
    $('scoreboard').classList.toggle('hidden', !inGame);
    document.querySelectorAll('.topbar .in-game').forEach(function (b) { b.classList.toggle('hidden', !inGame); });
    $('hud-mode-name').textContent = MODES[mode].label + (mode === 'sprint' ? ' 60s' : '');
    $('hud-mode-sub').textContent = mode === 'calm' ? 'Gentle rhythm · paint ahead'
      : mode === 'sprint' ? 'Wrong landing costs 3s' : 'One wrong landing ends it';
    $('wrap-best').classList.toggle('hidden', mode === 'sprint');
    $('wrap-time').classList.toggle('hidden', mode !== 'sprint');
  }

  function judge(k) {
    var need = queueAt(k), got = tileAt(k);
    landings++;
    lastJudge = { index: k, need: need, got: got, ok: got === need, at: performance.now() };
    var g = geo();
    if (got === need) {
      correct++; streak++; bestStreak = Math.max(bestStreak, streak);
      var pts = 1;
      if (streak % 10 === 0) { pts += 2; announce('Streak ×' + streak + '! Bonus +2.'); }
      score += pts;
      floaters.push({ x: g.ballX, y: g.tileTop - 26, text: '+' + pts, at: performance.now(), color: COLORS[need].fill });
      burst(g.ballX, g.tileTop, COLORS[need].fill, reduced ? 4 : 16);
      beep(COLORS[need].freq, 0.16, 'triangle', 0.14);
    } else {
      streak = 0;
      beep(196, 0.32, 'sawtooth', 0.10, 110);
      if (mode === 'sprint') {
        timeLeft = Math.max(0, timeLeft - 3);
        floaters.push({ x: g.ballX, y: g.tileTop - 26, text: '−3s', at: performance.now(), color: '#e5483c' });
        announce('Wrong tile: needed ' + describe(need) + ', got ' + (got < 0 ? 'unpainted' : describe(got)) + '. Minus 3 seconds.');
        if (timeLeft <= 0) return finish('time');
      } else {
        head = k; endReason = 'wrong';
        return finish('wrong');
      }
    }
    syncHud();
  }

  function finish(reason) {
    screen = 'over'; overAt = performance.now();
    var prevBest = best(mode), isBest = score > prevBest;
    if (isBest) store.set('best-' + mode, score);
    store.set('games', (store.get('games', 0) || 0) + 1);
    var title, text;
    if (reason === 'time') {
      title = "Time's up";
      text = 'Sprint finished with <strong>' + score + ' points</strong> · ' + correct + '/' + landings +
        ' clean landings · best streak ×' + bestStreak + (isBest ? ' · <strong>new best!</strong>' : ' · best ' + Math.max(prevBest, score)) + '.';
    } else if (reason === 'quit') {
      title = 'Run ended';
      text = 'You stopped at <strong>' + score + ' points</strong> · best streak ×' + bestStreak +
        (isBest ? ' · <strong>new best!</strong>' : ' · best ' + Math.max(prevBest, score)) + '.';
    } else {
      var j = lastJudge;
      title = 'Wrong landing';
      text = 'The ball needed <strong>' + describe(j.need) + '</strong> but the tile was <strong>' +
        (j.got < 0 ? 'unpainted ○' : describe(j.got)) + '</strong>. Score <strong>' + score + '</strong>' +
        ' · best streak ×' + bestStreak + (isBest ? ' · <strong>new best!</strong>' : ' · best ' + Math.max(prevBest, score)) + '.';
    }
    announce(title + '. Score ' + score + '.');
    setTimeout(function () { if (screen === 'over') showOverlay(title, text, 'Play again', 'Main menu', null); }, reason === 'wrong' ? 700 : 250);
    syncHud(); syncRecord();
  }

  function pause() {
    if (screen !== 'playing') return;
    screen = 'paused';
    showOverlay('Paused', MODES[mode].label + ' run · score <strong>' + score + '</strong> · streak ×' + streak +
      '. Next landing: <strong>' + describe(queueAt(nextLanding)) + '</strong>.', 'Resume', 'Restart', 'Main menu');
  }
  function resume() {
    if (screen !== 'paused') return;
    screen = 'playing'; hideOverlay(); lastTs = performance.now();
  }
  function toMenu() {
    screen = 'menu';
    $('play').classList.add('hidden'); $('start').classList.remove('hidden');
    hideOverlay(); syncModeButtons(); syncChrome(); syncRecord();
  }

  /* ---------- painting ---------- */
  function paint(index, colour) { // colour undefined = cycle
    if (screen !== 'playing') return false;
    if (index < nextLanding || index > nextLanding + 9) return false;
    var cur = tileAt(index);
    tiles[index] = (typeof colour === 'number') ? colour : (cur < 0 ? 0 : (cur + 1) % 3);
    taps++; pops[index] = performance.now();
    beep(COLORS[tiles[index]].freq * 1.5, 0.09, 'sine', 0.08);
    return true;
  }
  function cycleAtOffset(off) { return paint(nextLanding + off); }
  function setAtOffset(off, colour) { return paint(nextLanding + off, colour); }

  /* ---------- loop ---------- */
  function loop(ts) {
    raf = requestAnimationFrame(loop);
    var dt = Math.min(0.05, (ts - lastTs) / 1000 || 0); lastTs = ts;
    if (screen === 'playing') {
      head += dt / period();
      while (screen === 'playing' && head >= nextLanding) { var k = nextLanding; nextLanding++; judge(k); }
      if (screen === 'playing' && mode === 'sprint') {
        timeLeft -= dt;
        if (timeLeft <= 0) { timeLeft = 0; finish('time'); }
        syncTime();
      }
      // prune old tiles
      for (var i in tiles) if (+i < nextLanding - 3) delete tiles[i];
    }
    draw(ts);
  }

  function burst(x, y, color, n) {
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI - Math.PI, sp = 60 + Math.random() * 190;
      particles.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60, at: performance.now(), color: color, r: 2.5 + Math.random() * 3.5 });
    }
  }

  /* ---------- drawing ---------- */
  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function drawSymbol(c, x, y, size, ink) {
    ctx.save(); ctx.fillStyle = ink; ctx.strokeStyle = ink;
    if (c === 0) { // triangle
      ctx.beginPath(); ctx.moveTo(x, y - size * 0.62); ctx.lineTo(x + size * 0.58, y + size * 0.48); ctx.lineTo(x - size * 0.58, y + size * 0.48); ctx.closePath(); ctx.fill();
    } else if (c === 1) { // star
      ctx.beginPath();
      for (var i = 0; i < 10; i++) {
        var r = i % 2 ? size * 0.30 : size * 0.66, a = -Math.PI / 2 + i * Math.PI / 5;
        var px = x + Math.cos(a) * r, py = y + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath(); ctx.fill();
    } else { // diamond
      ctx.beginPath(); ctx.moveTo(x, y - size * 0.68); ctx.lineTo(x + size * 0.5, y); ctx.lineTo(x, y + size * 0.68); ctx.lineTo(x - size * 0.5, y); ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }
  function drawPattern(c, x, y, w, h) {
    ctx.save(); rr(x, y, w, h, 14); ctx.clip();
    ctx.globalAlpha = 0.20; ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#ffffff';
    if (c === 0) { // diagonal stripes
      ctx.lineWidth = 7;
      for (var d = -h; d < w + h; d += 26) { ctx.beginPath(); ctx.moveTo(x + d, y + h); ctx.lineTo(x + d + h, y); ctx.stroke(); }
    } else if (c === 1) { // dots
      ctx.fillStyle = '#3a2a12'; ctx.globalAlpha = 0.16;
      for (var px = x + 14; px < x + w; px += 26) for (var py = y + 14; py < y + h; py += 26) { ctx.beginPath(); ctx.arc(px, py, 4.5, 0, 7); ctx.fill(); }
    } else { // horizontal bands
      for (var by = y + 10; by < y + h; by += 24) ctx.fillRect(x, by, w, 7);
    }
    ctx.restore(); ctx.globalAlpha = 1;
  }

  function draw(now) {
    if (!W) return;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var g = geo();
    var grad = ctx.createLinearGradient(0, 0, 0, H);
    if (dark) { grad.addColorStop(0, '#14202e'); grad.addColorStop(1, '#274156'); }
    else { grad.addColorStop(0, '#fff3d6'); grad.addColorStop(1, '#ffe0ae'); }
    ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);

    // fairground backdrop: sun/moon, drifting clouds, bunting, confetti
    var drift = reduced ? 0 : (head * 14) % 340;
    ctx.fillStyle = dark ? '#fdf3dd' : '#ffd166';
    ctx.beginPath(); ctx.arc(W * 0.88, H * 0.20, Math.min(46, W * 0.05 + 18), 0, 7); ctx.fill();
    if (dark) { ctx.fillStyle = '#1a2c3c'; ctx.beginPath(); ctx.arc(W * 0.88 + 18, H * 0.20 - 10, Math.min(38, W * 0.04 + 14), 0, 7); ctx.fill(); }
    ctx.fillStyle = dark ? 'rgba(253,243,221,0.14)' : 'rgba(255,250,240,0.85)';
    [[0.14, 0.24, 1], [0.52, 0.16, 0.75], [0.70, 0.34, 0.6]].forEach(function (cl) {
      var cx = ((cl[0] * W - drift * 0.35) % (W + 320) + W + 320) % (W + 320) - 160;
      var cy = cl[1] * H, r = 26 * cl[2] * Math.min(1.3, W / 800 + 0.4);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, 7); ctx.arc(cx + r * 1.1, cy + r * 0.18, r * 0.78, 0, 7);
      ctx.arc(cx - r * 1.05, cy + r * 0.22, r * 0.7, 0, 7); ctx.fill();
    });
    var bunt = ['#ff5a4e', '#ffc93c', '#8b5cf6', '#17b8a6'];
    for (var bi = 0; bi * 54 < W + 54; bi++) {
      var bx2 = bi * 54 - (drift * 0.6 % 54), sag = Math.sin(bi * 1.7) * 5;
      ctx.fillStyle = bunt[bi % 4];
      ctx.beginPath(); ctx.moveTo(bx2, 0); ctx.lineTo(bx2 + 54, 0); ctx.lineTo(bx2 + 27, 34 + sag); ctx.closePath(); ctx.fill();
    }
    var confetti = ['rgba(255,90,78,0.5)', 'rgba(255,201,60,0.65)', 'rgba(139,92,246,0.45)', 'rgba(23,184,166,0.5)'];
    for (var s = 0; s < 26; s++) {
      var sx = ((s * 173.3 - drift) % (W + 40) + W + 40) % (W + 40) - 20;
      var sy = ((s * 97.7) % Math.max(60, H * 0.5)) + 52;
      ctx.fillStyle = dark ? 'rgba(253,243,221,0.5)' : confetti[s % 4];
      ctx.beginPath(); ctx.arc(sx, sy, s % 3 === 0 ? 3 : 2, 0, 7); ctx.fill();
    }

    // wooden runway planks (scrolling with the tiles)
    ctx.fillStyle = dark ? '#43301c' : '#b5763f';
    ctx.fillRect(0, g.ground, W, H - g.ground);
    ctx.fillStyle = dark ? 'rgba(253,243,221,0.22)' : 'rgba(255,247,234,0.55)';
    ctx.fillRect(0, g.ground, W, 3);
    ctx.strokeStyle = dark ? 'rgba(20,12,4,0.5)' : 'rgba(90,52,20,0.4)';
    ctx.lineWidth = 2;
    var plankOff = ((head * g.tileW) % 92 + 92) % 92;
    for (var px2 = -plankOff; px2 < W; px2 += 92) {
      ctx.beginPath(); ctx.moveTo(px2, g.ground + 4); ctx.lineTo(px2 - 14, H); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(0, g.ground + (H - g.ground) * 0.55); ctx.lineTo(W, g.ground + (H - g.ground) * 0.55); ctx.stroke();

    // landing guide
    ctx.save();
    ctx.strokeStyle = dark ? 'rgba(253,243,221,0.45)' : 'rgba(58,42,18,0.4)';
    ctx.lineWidth = 2; ctx.setLineDash([5, 7]);
    ctx.beginPath(); ctx.moveTo(g.ballX, g.tileTop - g.bounce - g.ballR - 14); ctx.lineTo(g.ballX, g.tileTop); ctx.stroke();
    ctx.restore();

    // tiles
    var from = Math.floor(head) - 3, to = Math.floor(head) + Math.ceil(W / g.tileW) + 3;
    for (var i = from; i <= to; i++) {
      var cx = g.ballX + (i - head) * g.tileW;
      var x = cx - g.tileW / 2 + 5, w = g.tileW - 10;
      if (x + w < -20 || x > W + 20) continue;
      var state = (i in tiles) ? tiles[i] : -1;
      var pop = pops[i] ? Math.max(0, 1 - (now - pops[i]) / 220) : 0;
      var lift = pop * 7, shrink = pop * 4;
      var y = g.tileTop - lift, h = g.tileH + lift;
      ctx.save();
      if (state < 0) {
        ctx.fillStyle = dark ? '#54606e' : '#e8dcc4';
        rr(x + shrink / 2, y, w - shrink, h, 14); ctx.fill();
        ctx.strokeStyle = dark ? 'rgba(253,243,221,0.5)' : 'rgba(122,90,44,0.55)';
        ctx.lineWidth = 2; ctx.setLineDash([6, 6]);
        rr(x + shrink / 2 + 2, y + 2, w - shrink - 4, h - 4, 12); ctx.stroke(); ctx.setLineDash([]);
        ctx.strokeStyle = dark ? '#d8e2e8' : '#a08b62'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(cx, y + h / 2, Math.min(17, w * 0.2), 0, 7); ctx.stroke();
      } else {
        ctx.fillStyle = COLORS[state].fill;
        rr(x + shrink / 2, y, w - shrink, h, 14); ctx.fill();
        drawPattern(state, x + shrink / 2, y, w - shrink, h);
        drawSymbol(state, cx, y + h / 2, Math.min(34, w * 0.36), COLORS[state].ink);
        if (labels) {
          ctx.fillStyle = 'rgba(43,32,18,0.74)';
          ctx.beginPath(); ctx.arc(x + 17, y + 17, 12, 0, 7); ctx.fill();
          ctx.fillStyle = '#fff7ea'; ctx.font = '800 13px ' + getComputedStyle(document.body).fontFamily;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(COLORS[state].letter, x + 17, y + 18);
        }
      }
      // wrong-landing cross
      if (lastJudge && !lastJudge.ok && lastJudge.index === i && now - lastJudge.at < 900) {
        ctx.strokeStyle = '#e5483c'; ctx.lineWidth = 7; ctx.lineCap = 'round';
        var r2 = Math.min(24, w * 0.28), cy2 = y + h / 2;
        ctx.beginPath();
        ctx.moveTo(cx - r2, cy2 - r2); ctx.lineTo(cx + r2, cy2 + r2);
        ctx.moveTo(cx + r2, cy2 - r2); ctx.lineTo(cx - r2, cy2 + r2);
        ctx.stroke();
      }
      // keyboard cursor
      if (screen === 'playing' && i === nextLanding + cursor) {
        ctx.strokeStyle = '#0f766e'; ctx.lineWidth = 3.5;
        rr(x - 3, y - 3, w + 6, h + 6, 17); ctx.stroke();
        ctx.fillStyle = '#0f766e';
        ctx.beginPath(); ctx.moveTo(cx - 9, y - 20); ctx.lineTo(cx + 9, y - 20); ctx.lineTo(cx, y - 9); ctx.closePath(); ctx.fill();
      }
      ctx.restore();
    }

    // ball
    var phase = head - Math.floor(head);
    if (screen === 'over' && endReason === 'wrong') phase = 0;
    var need = queueAt(Math.max(0, nextLanding - (phase === 0 && screen === 'over' ? 1 : 0)));
    if (screen === 'over' && endReason === 'wrong' && lastJudge) need = lastJudge.need;
    else need = queueAt(nextLanding);
    var hop = Math.sin(Math.PI * phase);
    var squash = phase < 0.09 || phase > 0.96 ? 0.82 : 1;
    var ballY = g.tileTop - g.ballR * squash - hop * g.bounce;
    // shadow
    ctx.fillStyle = 'rgba(58,42,18,0.32)';
    ctx.beginPath();
    ctx.ellipse(g.ballX, g.tileTop + 6, g.ballR * (1.05 - hop * 0.45), 7 - hop * 3, 0, 0, 7);
    ctx.fill();
    ctx.save();
    ctx.translate(g.ballX, ballY); ctx.scale(2 - squash > 1.18 ? 1.18 : (squash < 1 ? 1.14 : 1), squash);
    ctx.fillStyle = COLORS[need].fill;
    ctx.beginPath(); ctx.arc(0, 0, g.ballR, 0, 7); ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(58,42,18,0.6)'; ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.4)';
    ctx.beginPath(); ctx.arc(-g.ballR * 0.36, -g.ballR * 0.42, g.ballR * 0.22, 0, 7); ctx.fill();
    drawSymbol(need, 0, labels ? -g.ballR * 0.14 : 0, g.ballR * 0.78, COLORS[need].ink);
    if (labels) {
      ctx.fillStyle = COLORS[need].ink;
      ctx.font = '900 ' + Math.round(g.ballR * 0.52) + 'px ' + getComputedStyle(document.body).fontFamily;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(COLORS[need].letter, 0, g.ballR * 0.52);
    }
    ctx.restore();

    // particles + floaters
    particles = particles.filter(function (p) { return now - p.at < 620; });
    particles.forEach(function (p) {
      var t = (now - p.at) / 1000;
      ctx.globalAlpha = Math.max(0, 1 - t / 0.62);
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x + p.vx * t, p.y + p.vy * t + 320 * t * t, p.r, 0, 7); ctx.fill();
    });
    ctx.globalAlpha = 1;
    floaters = floaters.filter(function (f) { return now - f.at < 900; });
    floaters.forEach(function (f) {
      var t = (now - f.at) / 900;
      ctx.globalAlpha = 1 - t;
      ctx.fillStyle = f.color;
      ctx.font = '900 30px ' + getComputedStyle(document.body).fontFamily;
      ctx.textAlign = 'center';
      ctx.fillText(f.text, f.x + 44, f.y - t * 46);
    });
    ctx.globalAlpha = 1;
  }

  /* ---------- HUD / overlay ---------- */
  function announce(msg) { $('live').textContent = msg; }
  function syncTime() {
    var el = $('stat-time');
    if (mode !== 'sprint') { el.textContent = '–'; el.classList.remove('low'); return; }
    el.textContent = Math.ceil(timeLeft) + 's';
    el.classList.toggle('low', timeLeft <= 10);
  }
  function syncHud() {
    $('stat-score').textContent = score;
    var st = $('stat-streak');
    st.textContent = '×' + streak;
    st.classList.toggle('hot', streak >= 5);
    $('stat-best').textContent = Math.max(best(mode), score);
    syncTime();
    for (var i = 0; i < 3; i++) {
      var c = queueAt(nextLanding + i), chip = $('next-' + i);
      chip.className = 'next-sq c' + c + (i === 0 ? ' first' : '');
      chip.textContent = COLORS[c].symbol + (labels ? ' ' + COLORS[c].letter : '');
      chip.title = describe(c);
    }
    canvas.setAttribute('aria-label', 'Coloron track. Score ' + score + '. Next landing needs ' +
      describe(queueAt(nextLanding)) + ', then ' + describe(queueAt(nextLanding + 1)) + '.');
  }
  function syncRecord() {
    var parts = [];
    ['calm', 'classic', 'sprint'].forEach(function (m) {
      if (best(m) > 0) parts.push(MODES[m].label + ' best ' + best(m));
    });
    $('record').textContent = parts.length ? parts.join(' · ') : 'First run? The first two tiles are painted for you — find the rhythm.';
  }
  function syncModeButtons() {
    document.querySelectorAll('[data-mode]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-mode') === mode ? 'true' : 'false');
    });
  }
  var overlayAction = { primary: null, secondary: null, tertiary: null };
  function showOverlay(title, text, primary, secondary, tertiary) {
    $('ov-title').textContent = title;
    $('ov-text').innerHTML = text;
    var map = [['ov-primary', primary], ['ov-secondary', secondary], ['ov-tertiary', tertiary]];
    map.forEach(function (pair) {
      var b = $(pair[0]);
      if (pair[1]) { b.textContent = pair[1]; b.classList.remove('hidden'); }
      else b.classList.add('hidden');
    });
    $('overlay').classList.remove('hidden');
    $('ov-primary').focus();
  }
  function hideOverlay() { $('overlay').classList.add('hidden'); }

  /* ---------- input ---------- */
  canvas.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    if (screen !== 'playing') return;
    var r = canvas.getBoundingClientRect(), g = geo();
    var index = Math.round(head + (e.clientX - r.left - g.ballX) / g.tileW);
    cursor = Math.max(0, Math.min(6, index - nextLanding));
    paint(index);
  });
  document.querySelectorAll('[data-mode]').forEach(function (b) {
    b.addEventListener('click', function () {
      mode = b.getAttribute('data-mode'); store.set('mode', mode); syncModeButtons(); b.blur();
    });
  });
  $('btn-play').addEventListener('click', function () { this.blur(); start(mode); });
  $('btn-pause').addEventListener('click', function () { this.blur(); pause(); });
  $('btn-end').addEventListener('click', function () {
    this.blur();
    if (screen === 'playing' || screen === 'paused') { hideOverlay(); finish('quit'); }
  });
  function syncSound() {
    $('btn-sound').setAttribute('aria-pressed', muted ? 'false' : 'true');
    $('btn-sound').setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  function syncLabels() {
    $('btn-labels').setAttribute('aria-pressed', labels ? 'true' : 'false');
    $('btn-labels').setAttribute('aria-label', labels ? 'Letter labels on' : 'Letter labels off');
  }
  $('btn-sound').addEventListener('click', function () { muted = !muted; store.set('muted', muted); syncSound(); this.blur(); });
  $('btn-labels').addEventListener('click', function () { labels = !labels; store.set('labels', labels); syncLabels(); syncHud(); this.blur(); });
  $('ov-primary').addEventListener('click', function () {
    this.blur();
    if (screen === 'paused') resume(); else start(mode);
  });
  $('ov-secondary').addEventListener('click', function () {
    this.blur();
    if (screen === 'paused') start(mode); else toMenu();
  });
  $('ov-tertiary').addEventListener('click', function () { this.blur(); toMenu(); });

  document.addEventListener('keydown', function (e) {
    var k = e.key;
    if ([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(k) >= 0) e.preventDefault();
    if (k === 'Escape' || k === 'p' || k === 'P') {
      if (k === 'Escape' && fsElement()) return; // Esc exits fullscreen, no pause
      if (screen === 'playing') pause(); else if (screen === 'paused') resume();
      return;
    }
    if (k === 'm' || k === 'M') { muted = !muted; store.set('muted', muted); syncSound(); return; }
    if (k === 'l' || k === 'L') { labels = !labels; store.set('labels', labels); syncLabels(); syncHud(); return; }
    if (screen === 'menu' && (k === 'Enter' || k === ' ')) { start(mode); return; }
    if (screen === 'over' && k === 'Enter') { start(mode); return; }
    if (screen !== 'playing') return;
    if (k === 'ArrowRight') cursor = Math.min(6, cursor + 1);
    else if (k === 'ArrowLeft') cursor = Math.max(0, cursor - 1);
    else if (k === ' ' || k === 'ArrowUp') cycleAtOffset(cursor);
    else if (k === '1') setAtOffset(cursor, 0);
    else if (k === '2') setAtOffset(cursor, 1);
    else if (k === '3') setAtOffset(cursor, 2);
    else if (k === 'r' || k === 'R') setAtOffset(cursor, 0);
    else if (k === 'y' || k === 'Y') setAtOffset(cursor, 1);
    else if (k === 'v' || k === 'V') setAtOffset(cursor, 2);
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && screen === 'playing') pause();
  });
  window.addEventListener('resize', resize);
  window.addEventListener('pewplay-theme', function () { draw(performance.now()); });

  /* fullscreen: red button in-game, also in the menu. Safari iPhone has no
     element fullscreen: button hidden; a refused request hides it too. */
  var btnFs = $('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var elm = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (elm.requestFullscreen || elm.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function () {
    btnFs.blur();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var elm = document.documentElement;
        pr = elm.requestFullscreen ? elm.requestFullscreen() : elm.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });

  syncModeButtons(); syncChrome(); syncRecord(); syncSound(); syncLabels();

  /* test / screenshot hooks */
  window.Coloron = {
    start: start,
    pause: pause,
    resume: resume,
    paint: paint,
    cycleAtOffset: cycleAtOffset,
    setAtOffset: setAtOffset,
    paintAhead: function (n) { // paint the next n tiles correctly (screenshots/tests)
      for (var i = 0; i < (n || 6); i++) tiles[nextLanding + i] = queueAt(nextLanding + i);
      syncHud();
    },
    state: function () {
      var t = {};
      for (var i = nextLanding - 1; i < nextLanding + 8; i++) t[i] = (i in tiles) ? tiles[i] : -1;
      return {
        screen: screen, mode: mode, score: score, streak: streak, bestStreak: bestStreak,
        landings: landings, correct: correct, taps: taps, head: head, nextLanding: nextLanding,
        need: queueAt(nextLanding), queue: [queueAt(nextLanding), queueAt(nextLanding + 1), queueAt(nextLanding + 2), queueAt(nextLanding + 3)],
        tiles: t, cursor: cursor, timeLeft: timeLeft, period: period(),
        lastJudge: lastJudge, labels: labels, muted: muted, best: best(mode)
      };
    }
  };
})();
