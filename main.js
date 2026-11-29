'use strict';
/* main.js — interface du portage : ADF fournie par l'utilisateur (mémorisée localement), affichage (PixiJS, repli Canvas 2D), audio, entrées.
   Syntaxe volontairement limitée à ES2015 (WebView d'éditeurs / WebKit anciens). */
(function () {
  var VW = 320, VH = 285, FRAME_MS = 20, PAR = 1.067;          // zone visible PAL ; 50 images/s ; ratio de pixel PAL
  var $ = function (id) { return document.getElementById(id); };
  var el = { stage: $('stage'), ui: $('ui'), msg: $('msg'), play: $('btnPlay'), pad: $('pad'), zoneL: $('zoneL'), zoneR: $('zoneR'),
    jhint: $('jhint'), fhint: $('fhint'), fhintt: $('fhintt'), jbase: $('jbase'), jknob: $('jknob'), fbtn: $('fbtn'),
    mute: $('btnMute'), mode: $('btnMode'), sharp: $('btnSharp'), save: $('btnSave'), load: $('btnLoad'), kbd: $('btnKbd'), mouseBtn: $('btnMouse'),
    vkb: $('vkb'), helpov: $('helpov'), helpOk: $('btnHelpOk'), help: $('btnHelp'), help0: $('btnHelp0'), imp: $('btnImport'), adfFile: $('adfFile'), coverBtn: $('btnCover'), coverFile: $('coverFile'), cover: $('cover'), coverfb: $('coverfb'), install: $('btnInstall'), mouse: $('mouse'), mpad: $('mpad'), mL: $('mL'), mR: $('mR'), toast: $('toast'), sndtxt: $('sndtxt'), lvl: $('lvlbar') };
  var game = null, adf = null, am = null, running = false, paused = false, muted = false, sharp = true, failed = false;

  function say(t, err) { el.msg.textContent = t; el.msg.className = err ? 'err' : ''; }
  function fatal(e) { running = false; failed = true; console.error(e); el.ui.style.display = 'flex'; say('Erreur du moteur : ' + (e && e.message ? e.message : e), true); el.play.disabled = true; }


  // ---------- stockage local (IndexedDB) : ADF de l'utilisateur et jaquette ----------
  function idb() {
    return new Promise(function (res, rej) {
      if (!window.indexedDB) return rej(new Error('IndexedDB indisponible'));
      var r = indexedDB.open('speedball-pwa', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
      r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); };
    });
  }
  function idbGet(k) {
    return idb().then(function (db) { return new Promise(function (res, rej) { var q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = function () { res(q.result); }; q.onerror = function () { rej(q.error); }; }); })['catch'](function () { return undefined; });
  }
  function idbSet(k, v) {
    return idb().then(function (db) { return new Promise(function (res, rej) { var t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = function () { res(); }; t.onerror = function () { rej(t.error); }; }); })['catch'](function () { /* non bloquant */ });
  }

  // ---------- ADF : fournie par l'utilisateur (jamais téléchargée), puis mémorisée dans cet appareil ----------
  function useAdf(buf, label, persist) {
    try {
      var u8 = new Uint8Array(buf);
      game = AdfLoad.prepare(u8); adf = u8;
      say('Jeu prêt (' + label + '). Touche « Jouer ».'); el.play.disabled = false; el.imp.textContent = 'Changer d\u2019ADF\u2026';
      if (persist) { idbSet('adf', buf); try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* ignoré */ } }
      return true;
    } catch (e) {
      game = null; adf = null; el.play.disabled = true;
      say('ADF refusée : ' + e.message + ' (il faut l\u2019image Speedball v1.10a, 901 120 octets).', true); return false;
    }
  }
  function initAdf() {
    idbGet('adf').then(function (buf) {
      if (buf && useAdf(buf, 'ADF mémorisée dans cet appareil', false)) return;
      say('Importe ta propre image disquette (ADF) de Speedball v1.10a : elle reste dans cet appareil et n\u2019est jamais envoyée.');
    });
  }
  function readAdfFile(f) {
    if (!f) return; var fr = new FileReader();
    fr.onload = function () { useAdf(fr.result, '\u00ab ' + f.name + ' \u00bb', true); };
    fr.onerror = function () { say('Lecture du fichier impossible.', true); };
    fr.readAsArrayBuffer(f);
  }
  el.imp.addEventListener('click', function () { el.adfFile.click(); });
  el.adfFile.addEventListener('change', function (e) { readAdfFile(e.target.files && e.target.files[0]); e.target.value = ''; });
  document.addEventListener('dragover', function (e) { if (!running) e.preventDefault(); });
  document.addEventListener('drop', function (e) { if (running) return; e.preventDefault(); readAdfFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]); });

  // ---------- jaquette : copie téléchargée au 1er lancement (Wikimedia), conservée localement ; ou image choisie par l'utilisateur ----------
  var COVER_URLS = ['https://upload.wikimedia.org/wikipedia/en/8/81/Speedball_video_game_cover.jpg',
                    'https://en.wikipedia.org/wiki/Special:FilePath/Speedball_video_game_cover.jpg'];
  var coverUrl = null;
  function showCover(blob) {
    if (coverUrl) URL.revokeObjectURL(coverUrl);
    coverUrl = URL.createObjectURL(blob);
    el.cover.onload = function () { el.cover.style.display = 'block'; el.coverfb.style.display = 'none'; };
    el.cover.onerror = function () { el.cover.style.display = 'none'; el.coverfb.style.display = 'block'; };
    el.cover.src = coverUrl;
  }
  function fetchCover(i) {
    if (i >= COVER_URLS.length) return;                            // hors-ligne ou introuvable : l'écran-titre de secours reste affiché
    try {
      fetch(COVER_URLS[i], { mode: 'cors' }).then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.blob(); })
        .then(function (b) { if (!/^image\//.test(b.type) || b.size < 2000 || b.size > 1500000) throw new Error('image inattendue'); return idbSet('cover', b).then(function () { showCover(b); }); })['catch'](function () { fetchCover(i + 1); });
    } catch (e) { fetchCover(i + 1); }
  }
  function initCover() {
    idbGet('cover_user').then(function (u) {
      if (u) { showCover(u); return; }
      idbGet('cover').then(function (c) { if (c) showCover(c); else fetchCover(0); });
    });
  }
  el.coverBtn.addEventListener('click', function () { el.coverFile.click(); });
  el.coverFile.addEventListener('change', function (e) {
    var f = e.target.files && e.target.files[0]; e.target.value = ''; if (!f) return;
    var img = new Image(), u = URL.createObjectURL(f);
    img.onload = function () {
      var s = Math.min(1, 480 / img.height), cv = document.createElement('canvas'); cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(u);
      cv.toBlob(function (b) { if (b) { idbSet('cover_user', b).then(function () { showCover(b); }); } }, 'image/jpeg', 0.88);
    };
    img.onerror = function () { URL.revokeObjectURL(u); say('Image illisible.', true); };
    img.src = u;
  });

  // ---------- PWA : service worker + bouton « Installer » (navigateurs compatibles) ----------
  var deferredInstall = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferredInstall = e; el.install.style.display = 'inline-block'; });
  el.install.addEventListener('click', function () { if (!deferredInstall) return; deferredInstall.prompt(); deferredInstall = null; el.install.style.display = 'none'; });
  function registerSW() {
    if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      reg.addEventListener('updatefound', function () {
        var nw = reg.installing; if (!nw) return;
        nw.addEventListener('statechange', function () { if (nw.state === 'installed' && navigator.serviceWorker.controller) toast('Mise à jour prête : elle s\u2019appliquera au prochain lancement.'); });
      });
    })['catch'](function () { /* hors HTTPS / refusé : l'application reste utilisable en ligne */ });
  }

  // ---------- affichage ----------
  var frameBuf8 = new Uint8Array(VW * VH * 4), frame32 = new Uint32Array(frameBuf8.buffer);
  var curSx = 2;
  var pixi = null, baseTex = null, sprite = null, canvas2d = null, ctx2d = null, imageData = null;

  function initDisplay() {
    el.stage.innerHTML = '';
    if (window.PIXI) {
      try {
        pixi = new PIXI.Application({ resizeTo: el.stage, backgroundColor: 0x000000, antialias: false, autoStart: false,
          resolution: Math.min(window.devicePixelRatio || 1, 3), autoDensity: true, powerPreference: 'low-power' });
        el.stage.appendChild(pixi.view);
        var res = new PIXI.BufferResource(frameBuf8, { width: VW, height: VH });
        baseTex = new PIXI.BaseTexture(res, { scaleMode: sharp ? PIXI.SCALE_MODES.NEAREST : PIXI.SCALE_MODES.LINEAR });
        sprite = new PIXI.Sprite(new PIXI.Texture(baseTex));
        pixi.stage.addChild(sprite);
        pixi.renderer.on('resize', layout);
        return;
      } catch (e) {
        console.warn('PixiJS indisponible, repli sur Canvas 2D :', e);
        try { if (pixi) pixi.destroy(true); } catch (e2) { /* ignoré */ }
        pixi = null; baseTex = null; sprite = null; el.stage.innerHTML = '';
      }
    }
    canvas2d = document.createElement('canvas'); canvas2d.width = VW; canvas2d.height = VH;
    canvas2d.style.position = 'absolute'; canvas2d.style.imageRendering = sharp ? 'pixelated' : 'auto';
    el.stage.appendChild(canvas2d);
    ctx2d = canvas2d.getContext('2d');
    if (ctx2d) imageData = new ImageData(new Uint8ClampedArray(frameBuf8.buffer), VW, VH);
  }
  function layout() {
    var W = el.stage.clientWidth || window.innerWidth, H = el.stage.clientHeight || window.innerHeight;
    var s = Math.min(W / (VW * PAR), H / VH), sx = s * PAR, sy = s, w = VW * sx, h = VH * sy;
    curSx = sx;
    var portrait = H / W > 1.35;
    var x = (W - w) / 2, y = portrait ? Math.max(8, H * 0.04) : (H - h) / 2;
    if (sprite) { sprite.scale.set(sx, sy); sprite.position.set(x, y); if (pixi) pixi.renderer.render(pixi.stage); }
    else if (canvas2d) { var st = canvas2d.style; st.width = w + 'px'; st.height = h + 'px'; st.left = x + 'px'; st.top = y + 'px'; }
  }
  function present() {
    am.copyVisible(frame32);
    if (pixi) { baseTex.update(); pixi.renderer.render(pixi.stage); }
    else if (ctx2d) ctx2d.putImageData(imageData, 0, 0);
  }
  window.addEventListener('resize', function () { setTimeout(function () { layout(); padSizes(); panels(); }, 60); });
  window.addEventListener('orientationchange', function () { setTimeout(function () { layout(); padSizes(); panels(); }, 250); });

  // ---------- audio : tampons planifiés + mode média de secours + diagnostics (leçons du RETEX Beach Volley) ----------
  var snd = { ctx: null, gain: null, an: null, mdest: null, audioEl: null, mode: 'media', next: 0, prodWin: 0, outWin: 0, bad: 0, switched: false, note: '' };
  var anBuf = null;
  try { var saved = window.localStorage && localStorage.getItem('spd_snd_mode_v2'); if (saved === 'direct') snd.mode = 'direct'; } catch (e) { /* stockage indisponible */ }

  function beep() {
    if (!snd.ctx || !snd.gain) return;
    try {
      var o = snd.ctx.createOscillator(), g = snd.ctx.createGain(), t = snd.ctx.currentTime;
      o.frequency.value = 880; g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.25, t + 0.01); g.gain.linearRampToValueAtTime(0.0001, t + 0.16);
      o.connect(g); g.connect(snd.gain); o.start(t); o.stop(t + 0.18);
    } catch (e) { /* ignoré */ }
  }
  function applyMode(m, withBeep) {
    var ctx = snd.ctx; if (!ctx) return;
    if (m === 'media' && typeof ctx.createMediaStreamDestination !== 'function') { snd.note = 'mode média indisponible'; m = 'direct'; }
    if (m === 'media') {
      try { snd.an.disconnect(ctx.destination); } catch (e) { /* déjà déconnecté */ }
      if (!snd.mdest) { snd.mdest = ctx.createMediaStreamDestination(); snd.gain.connect(snd.mdest); }
      if (!snd.audioEl) { snd.audioEl = document.createElement('audio'); snd.audioEl.setAttribute('playsinline', ''); snd.audioEl.style.display = 'none'; document.body.appendChild(snd.audioEl); }
      snd.audioEl.srcObject = snd.mdest.stream;
      var p = snd.audioEl.play(); if (p && p.catch) p.catch(function () { snd.note = 'Son bloqué : touche l\u2019écran'; });
    } else {
      if (snd.audioEl) { try { snd.audioEl.pause(); snd.audioEl.srcObject = null; } catch (e) { /* ignoré */ } }
      try { snd.an.connect(ctx.destination); } catch (e) { /* déjà connecté */ }
    }
    snd.mode = m; snd.bad = 0;
    try { localStorage.setItem('spd_snd_mode_v2', m); } catch (e) { /* ignoré */ }
    if (withBeep) beep();
  }
  // À appeler DANS un vrai geste utilisateur (click) : crée le contexte, joue un tampon silencieux, reprend.
  function sndStart() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { snd.note = 'WebAudio indisponible'; return 44100; }
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* non supporté */ }
    try {
      var ctx = new AC(); snd.ctx = ctx;
      snd.gain = ctx.createGain(); snd.gain.gain.value = muted ? 0 : 1;
      snd.an = ctx.createAnalyser(); snd.an.fftSize = 1024; anBuf = new Float32Array(snd.an.fftSize);
      snd.gain.connect(snd.an); snd.an.connect(ctx.destination);
      var sb = ctx.createBuffer(1, 1, 22050), ss = ctx.createBufferSource(); ss.buffer = sb; ss.connect(ctx.destination); ss.start(0);   // déverrouillage iOS
      if (ctx.resume) ctx.resume();
      applyMode(snd.mode, false);
      return ctx.sampleRate || 44100;
    } catch (e) { snd.ctx = null; snd.note = 'Audio : ' + e.message; return 44100; }
  }
  function sndPush() {                                           // une trame d'émulation -> un tampon planifié
    if (!snd.ctx || !am.audN) return;
    var ctx = snd.ctx, n = am.audN, i, v, pk = 0, L = am.audL, R = am.audR;
    for (i = 0; i < n; i++) { v = L[i] < 0 ? -L[i] : L[i]; if (v > pk) pk = v; v = R[i] < 0 ? -R[i] : R[i]; if (v > pk) pk = v; }
    if (pk > snd.prodWin) snd.prodWin = pk;
    var now = ctx.currentTime;
    if (snd.next < now + 0.01) snd.next = now + 0.07;             // sous-alimentation : on recale avec 70 ms de marge
    if (snd.next > now + 0.16) return;                            // trop d'avance (rafales, contexte lent/figé) : on saute cette trame pour garder une latence basse
    var buf = ctx.createBuffer(2, n, ctx.sampleRate);
    buf.getChannelData(0).set(L.subarray(0, n)); buf.getChannelData(1).set(R.subarray(0, n));
    var src = ctx.createBufferSource(); src.buffer = buf; src.connect(snd.gain); src.start(snd.next);
    snd.next += n / ctx.sampleRate;
  }
  function sndUnlock() {                                          // reprise sur n'importe quel geste ultérieur
    if (!snd.ctx) return;
    if (snd.ctx.state !== 'running' && snd.ctx.resume) snd.ctx.resume();
    if (snd.mode === 'media' && snd.audioEl && snd.audioEl.paused) { var p = snd.audioEl.play(); if (p && p.catch) p.catch(function () {}); }
  }
  ['touchend', 'click', 'keydown'].forEach(function (n) { document.addEventListener(n, sndUnlock, true); });

  function sndDiag() {                                            // 4 fois par seconde : niveau mesuré + état
    if (!snd.ctx) { el.sndtxt.textContent = 'son : ' + (snd.note || 'indisponible'); return; }
    var pkOut = 0;
    try { snd.an.getFloatTimeDomainData(anBuf); for (var i = 0; i < anBuf.length; i++) { var a = anBuf[i] < 0 ? -anBuf[i] : anBuf[i]; if (a > pkOut) pkOut = a; } } catch (e) { /* ignoré */ }
    if (pkOut > snd.outWin) snd.outWin = pkOut;
    el.lvl.style.width = Math.min(100, Math.round(pkOut * 140)) + '%';
    var st = snd.ctx.state, txt = 'son : ' + st + ' · ' + snd.mode;
    if (st !== 'running') txt += ' · <b>Son bloqué : touche l\u2019écran</b>';
    else if (snd.note) txt += ' · <b>' + snd.note + '</b>';
    el.sndtxt.innerHTML = txt;
  }
  var diagN = 0;
  setInterval(function () {
    if (!running) return;
    sndDiag(); diagN++;
    if (diagN % 4 === 0 && snd.ctx) {                             // toutes les secondes : le jeu produit du son mais rien n'atteint la sortie ?
      if (snd.mode === 'direct' && !muted && snd.ctx.state === 'running' && snd.prodWin > 0.05 && snd.outWin < 0.0005) snd.bad++; else snd.bad = 0;
      if (snd.bad >= 3 && !snd.switched) { snd.switched = true; snd.note = 'bascule auto en mode média'; applyMode('media', true); }
      snd.prodWin = 0; snd.outWin = 0;
    }
  }, 250);
  el.mute.addEventListener('click', function () {
    muted = !muted; el.mute.textContent = muted ? '🔇' : '🔊';
    if (snd.gain) snd.gain.gain.value = muted ? 0 : 1;            // gain à 0 (et non disconnect : la sonde de niveau reste branchée)
  });
  el.mode.addEventListener('click', function () { snd.note = ''; applyMode(snd.mode === 'direct' ? 'media' : 'direct', true); sndUnlock(); });


  // ---------- aide rapide (met le jeu en pause pendant son affichage ; s'ouvre seule à la 1re partie) ----------
  var HELP_KEY = 'spd_help_seen';
  function openHelp() {
    el.helpov.style.display = 'flex';
    if (running) paused = true;
  }
  function closeHelp() {
    el.helpov.style.display = 'none';
    try { localStorage.setItem(HELP_KEY, '1'); } catch (e) { /* ignoré */ }
    if (paused) { paused = false; snd.next = 0; sndUnlock(); }
  }
  el.help.addEventListener('click', openHelp); el.help0.addEventListener('click', openHelp); el.helpOk.addEventListener('click', closeHelp);

  // ---------- entrées ----------
  var touchJoy = { l: 0, r: 0, u: 0, d: 0, f: 0 }, keyJoy = { l: 0, r: 0, u: 0, d: 0, f: 0 };
  var RAW = { Digit1: 1, Digit2: 2, Digit3: 3, Digit4: 4, Digit5: 5, Digit6: 6, Digit7: 7, Digit8: 8, Digit9: 9, Digit0: 10,
    KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18, KeyP: 0x19,
    KeyA: 0x20, KeyS: 0x21, KeyD: 0x22, KeyF: 0x23, KeyG: 0x24, KeyH: 0x25, KeyJ: 0x26, KeyK: 0x27, KeyL: 0x28,
    KeyZ: 0x31, KeyX: 0x32, KeyC: 0x33, KeyV: 0x34, KeyB: 0x35, KeyN: 0x36, KeyM: 0x37,
    Space: 0x40, Backspace: 0x41, Tab: 0x42, Enter: 0x44, Escape: 0x45, Delete: 0x46,
    F1: 0x50, F2: 0x51, F3: 0x52, F4: 0x53, F5: 0x54, F6: 0x55, F7: 0x56, F8: 0x57, F9: 0x58, F10: 0x59 };
  var FIRE = { Space: 1, ControlLeft: 1, ControlRight: 1, KeyZ: 1, KeyX: 1, Enter: 1 };
  var DIRS = { ArrowLeft: 'l', ArrowRight: 'r', ArrowUp: 'u', ArrowDown: 'd' };

  window.addEventListener('keydown', function (e) {
    if (!running || paused) return;
    if (DIRS[e.code]) { keyJoy[DIRS[e.code]] = 1; e.preventDefault(); return; }
    if (FIRE[e.code]) keyJoy.f = 1;
    if (RAW[e.code] !== undefined && !e.repeat) am.keyEvent(RAW[e.code], true);
    if (RAW[e.code] !== undefined || FIRE[e.code]) e.preventDefault();
  });
  window.addEventListener('keyup', function (e) {
    if (!running) return;
    if (DIRS[e.code]) { keyJoy[DIRS[e.code]] = 0; e.preventDefault(); return; }
    if (FIRE[e.code]) keyJoy.f = 0;
    if (RAW[e.code] !== undefined) { am.keyEvent(RAW[e.code], false); e.preventDefault(); }
  });
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // --- joystick et bouton FLOTTANTS : apparaissent sous le pouce (moitié gauche / moitié droite de l'écran) ---
  var jsize = 220, fsize = 172;
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function place(node, cx, cy, size) { node.style.width = size + 'px'; node.style.height = size + 'px'; node.style.left = Math.round(cx - size / 2) + 'px'; node.style.top = Math.round(cy - size / 2) + 'px'; node.style.lineHeight = size + 'px'; }
  function padSizes() {
    var W = window.innerWidth, H = window.innerHeight, m = Math.min(W, H);
    jsize = Math.round(Math.max(150, Math.min(230, m * 0.52))); fsize = Math.round(jsize * 0.8);
    place(el.jhint, jsize / 2 + 22, H - jsize / 2 - 22, jsize);
    place(el.fhint, W - fsize / 2 - 26, H - fsize / 2 - 26, fsize); el.fhint.style.fontSize = '16px'; el.fhintt.textContent = 'FEU';
  }
  var joyId = null, jcx = 0, jcy = 0;
  function joyUpdate(ev) {
    var R = jsize / 2, dx = ev.clientX - jcx, dy = ev.clientY - jcy, m = Math.sqrt(dx * dx + dy * dy);
    if (m > R) { dx *= R / m; dy *= R / m; }
    el.jknob.style.transform = 'translate(' + dx * 0.6 + 'px,' + dy * 0.6 + 'px)';
    var t = R * 0.24;
    touchJoy.l = dx < -t ? 1 : 0; touchJoy.r = dx > t ? 1 : 0; touchJoy.u = dy < -t ? 1 : 0; touchJoy.d = dy > t ? 1 : 0;
  }
  function joyEnd(ev) {
    if (ev.pointerId !== joyId) return;
    joyId = null; touchJoy.l = touchJoy.r = touchJoy.u = touchJoy.d = 0; el.jknob.style.transform = '';
    el.jbase.style.display = 'none'; el.jhint.style.display = 'block';
  }
  el.zoneL.addEventListener('pointerdown', function (ev) {
    if (joyId !== null) return;
    joyId = ev.pointerId; try { el.zoneL.setPointerCapture(ev.pointerId); } catch (e) { /* ignoré */ }
    var h = jsize / 2; jcx = clamp(ev.clientX, h, window.innerWidth - h); jcy = clamp(ev.clientY, h, window.innerHeight - h);
    place(el.jbase, jcx, jcy, jsize); el.jbase.style.display = 'block'; el.jhint.style.display = 'none';
    joyUpdate(ev); ev.preventDefault();
  });
  el.zoneL.addEventListener('pointermove', function (ev) { if (ev.pointerId === joyId) joyUpdate(ev); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (n) { el.zoneL.addEventListener(n, joyEnd); });

  var fireId = null;
  el.zoneR.addEventListener('pointerdown', function (ev) {
    if (fireId !== null) return;
    fireId = ev.pointerId; try { el.zoneR.setPointerCapture(ev.pointerId); } catch (e) { /* ignoré */ }
    var h = fsize / 2; place(el.fbtn, clamp(ev.clientX, h, window.innerWidth - h), clamp(ev.clientY, h, window.innerHeight - h), fsize);
    el.fbtn.textContent = 'FEU'; el.fbtn.style.display = 'block'; el.fhint.style.display = 'none';
    touchJoy.f = 1; ev.preventDefault();
  });
  function fireEnd(ev) {
    if (ev.pointerId !== fireId) return;
    fireId = null; touchJoy.f = 0; el.fbtn.style.display = 'none'; el.fhint.style.display = 'block';
  }
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (n) { el.zoneR.addEventListener(n, fireEnd); });

  // --- boutons de la barre du haut (touches Amiga directes) ---
  Array.prototype.forEach.call(document.querySelectorAll('#keys button[data-key]'), function (b) {
    var raw = +b.getAttribute('data-key');
    b.addEventListener('pointerdown', function (ev) { if (am) am.keyEvent(raw, true); b.classList.add('down'); ev.preventDefault(); });
    var up = function () { if (am) am.keyEvent(raw, false); b.classList.remove('down'); };
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('pointerleave', up);
  });

  // --- clavier virtuel (codes bruts Amiga) ---
  var KROWS = [
    [['ESC', 0x45, 1.4], ['F1', 0x50], ['F2', 0x51], ['F3', 0x52], ['F4', 0x53], ['F5', 0x54], ['F6', 0x55], ['F7', 0x56], ['F8', 0x57], ['F9', 0x58], ['F10', 0x59]],
    [['`', 0x00], ['1', 1], ['2', 2], ['3', 3], ['4', 4], ['5', 5], ['6', 6], ['7', 7], ['8', 8], ['9', 9], ['0', 10], ['-', 0x0b], ['=', 0x0c], ['\u232b', 0x41, 1.6]],
    [['Tab', 0x42, 1.5], ['Q', 0x10], ['W', 0x11], ['E', 0x12], ['R', 0x13], ['T', 0x14], ['Y', 0x15], ['U', 0x16], ['I', 0x17], ['O', 0x18], ['P', 0x19], ['[', 0x1a], [']', 0x1b], ['Del', 0x46, 1.2]],
    [['Ctrl', 0x63, 1.7, 1], ['A', 0x20], ['S', 0x21], ['D', 0x22], ['F', 0x23], ['G', 0x24], ['H', 0x25], ['J', 0x26], ['K', 0x27], ['L', 0x28], [';', 0x29], ['\'', 0x2a], ['\u23ce', 0x44, 1.9]],
    [['\u21e7', 0x60, 2.1, 1], ['Z', 0x31], ['X', 0x32], ['C', 0x33], ['V', 0x34], ['B', 0x35], ['N', 0x36], ['M', 0x37], [',', 0x38], ['.', 0x39], ['/', 0x3a], ['\u21e7', 0x61, 2.1, 1]],
    [['Alt', 0x64, 1.7, 1], ['Espace', 0x40, 7], ['\u2190', 0x4f], ['\u2191', 0x4c], ['\u2193', 0x4d], ['\u2192', 0x4e]]
  ];
  var latched = {};
  (function buildKbd() {
    KROWS.forEach(function (row) {
      var r = document.createElement('div'); r.className = 'kr';
      row.forEach(function (k) {
        var b = document.createElement('button'); b.className = 'k'; b.textContent = k[0];
        var w = k[2] || 1; b.style.webkitFlexGrow = w; b.style.flexGrow = w;
        var raw = k[1], latch = !!k[3];
        if (latch) {
          b.addEventListener('pointerdown', function (ev) {
            ev.preventDefault(); if (!am) return;
            latched[raw] = !latched[raw]; am.keyEvent(raw, latched[raw]); b.classList.toggle('latch', latched[raw]);
          });
        } else {
          b.addEventListener('pointerdown', function (ev) { ev.preventDefault(); if (am) am.keyEvent(raw, true); b.classList.add('down'); });
          var up = function () { if (b.classList.contains('down')) { if (am) am.keyEvent(raw, false); b.classList.remove('down'); } };
          b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('pointerleave', up);
        }
        r.appendChild(b);
      });
      el.vkb.appendChild(r);
    });
  })();
  var kbdOn = false, mouseOn = false;
  function panels() {                                             // clavier + souris s'adaptent à la hauteur disponible
    var H = window.innerHeight, kh = clamp(Math.floor((H * 0.45) / 6) - 4, 24, 34);
    Array.prototype.forEach.call(el.vkb.querySelectorAll('.k'), function (k) { k.style.height = kh + 'px'; });
    el.vkb.style.display = kbdOn ? 'block' : 'none';
    el.mouse.style.display = mouseOn ? 'block' : 'none';
    var kbH = kbdOn ? el.vkb.offsetHeight : 0, bottom = kbdOn ? kbH + 10 : 12;
    var topEdge = $('keys').getBoundingClientRect().bottom + 6;
    var avail = H - bottom - topEdge, padH = clamp(avail - 52, 56, 150);
    el.mouse.style.bottom = bottom + 'px'; el.mpad.style.height = padH + 'px'; el.mpad.style.lineHeight = (padH - 4) + 'px';
    el.kbd.classList.toggle('on', kbdOn); el.mouseBtn.classList.toggle('on', mouseOn);
  }
  el.kbd.addEventListener('click', function () { kbdOn = !kbdOn; panels(); });

  // --- souris virtuelle : pavé tactile relatif + boutons gauche/droit (port 0 : JOY0DAT, CIA-A bit 6, POTGOR bit 10) ---
  var mdx = 0, mdy = 0, mLast = null, mId = null, mDown = 0, mMoved = 0, tapFrames = 0, mBtnL = 0, mBtnR = 0;
  el.mouseBtn.addEventListener('click', function () {
    mouseOn = !mouseOn; if (am) am.mouseMode = mouseOn; panels();
    if (!mouseOn) { mdx = mdy = 0; tapFrames = 0; mBtnL = mBtnR = 0; }
  });
  el.mpad.addEventListener('pointerdown', function (ev) {
    if (mId !== null) return; mId = ev.pointerId; try { el.mpad.setPointerCapture(ev.pointerId); } catch (e) { /* ignoré */ }
    mLast = { x: ev.clientX, y: ev.clientY }; mDown = Date.now(); mMoved = 0; ev.preventDefault();
  });
  el.mpad.addEventListener('pointermove', function (ev) {
    if (ev.pointerId !== mId) return;
    var dx = ev.clientX - mLast.x, dy = ev.clientY - mLast.y; mLast = { x: ev.clientX, y: ev.clientY };
    mMoved += Math.abs(dx) + Math.abs(dy);
    var g = 1.4 / curSx; mdx += dx * g; mdy += dy * g;
  });
  function mpadEnd(ev) {
    if (ev.pointerId !== mId) return; mId = null;
    if (ev.type === 'pointerup' && Date.now() - mDown < 250 && mMoved < 8) tapFrames = 5;       // tape = clic gauche
  }
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (n) { el.mpad.addEventListener(n, mpadEnd); });
  function holdBtn(node, setter) {
    node.addEventListener('pointerdown', function (ev) { setter(1); node.classList.add('down'); try { node.setPointerCapture(ev.pointerId); } catch (e) { /* ignoré */ } ev.preventDefault(); });
    var up = function () { setter(0); node.classList.remove('down'); };
    node.addEventListener('pointerup', up); node.addEventListener('pointercancel', up); node.addEventListener('lostpointercapture', up);
  }
  holdBtn(el.mL, function (v) { mBtnL = v; }); holdBtn(el.mR, function (v) { mBtnR = v; });
  function applyMouse() {
    if (!mouseOn) return;
    var ix = mdx < 0 ? Math.ceil(mdx) : Math.floor(mdx), iy = mdy < 0 ? Math.ceil(mdy) : Math.floor(mdy);
    mdx -= ix; mdy -= iy;
    var l = mBtnL || tapFrames > 0; if (tapFrames > 0) tapFrames--;
    am.setMouse(ix, iy, l, mBtnR);
  }

  // --- sauvegarde / chargement rapides de l'état complet (localStorage) ---
  var SAVE_KEY = 'spd_quicksave_v1', toastT = null;
  function toast(msg) { el.toast.textContent = msg; el.toast.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(function () { el.toast.style.display = 'none'; }, 2200); }
  function quickSave() {
    if (!am || !running) { toast('Rien à sauvegarder'); return; }
    try {
      var str = AmigaLib.packState(am.saveState());
      localStorage.setItem(SAVE_KEY, str); localStorage.setItem(SAVE_KEY + '_t', String(Date.now()));
      toast('État sauvegardé (' + (str.length >> 10) + ' Ko)');
    } catch (e) { toast('Sauvegarde impossible : ' + (e && e.name === 'QuotaExceededError' ? 'stockage du navigateur plein' : (e && e.message))); }
  }
  function quickLoad() {
    if (!am) return;
    try {
      var str = localStorage.getItem(SAVE_KEY);
      if (!str) { toast('Aucune sauvegarde'); return; }
      am.loadState(AmigaLib.unpackState(str));
      snd.next = 0; mdx = mdy = 0; present();
      toast('État chargé');
    } catch (e) { toast('Chargement impossible : ' + (e && e.message)); }
  }
  el.save.addEventListener('click', quickSave); el.load.addEventListener('click', quickLoad);

  el.sharp.addEventListener('click', function () {
    sharp = !sharp;
    if (baseTex) baseTex.scaleMode = sharp ? PIXI.SCALE_MODES.NEAREST : PIXI.SCALE_MODES.LINEAR;
    if (canvas2d) canvas2d.style.imageRendering = sharp ? 'pixelated' : 'auto';
    if (am) present();
  });

  // ---------- boucle principale : 50 images/s, indépendante de la fréquence d'écran ----------
  var last = 0, acc = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    var dt = now - last; last = now; if (dt > 100) dt = 100;
    if (!running || paused) { acc = 0; return; }
    acc += dt;
    var n = 0;
    try {
      while (acc >= FRAME_MS && n < 4) {
        am.setJoy(touchJoy.l | keyJoy.l, touchJoy.r | keyJoy.r, touchJoy.u | keyJoy.u, touchJoy.d | keyJoy.d, touchJoy.f | keyJoy.f);
        applyMouse(); am.runFrame(); sndPush(); acc -= FRAME_MS; n++;
      }
      if (n > 0) present();
    } catch (e) { fatal(e); }
    if (n === 4) acc = 0;                                         // trop de retard : on abandonne le rattrapage
  }
  requestAnimationFrame(function (t) { last = t; requestAnimationFrame(loop); });

  document.addEventListener('visibilitychange', function () {
    if (!am || failed) return;
    running = !document.hidden;
    if (snd.ctx) { if (document.hidden) { if (snd.ctx.suspend) snd.ctx.suspend(); } else sndUnlock(); }
  });

  // Gestionnaire de démarrage branché AVANT toute initialisation risquée (Pixi, audio) : un échec ne rend pas la page inerte.
  el.play.addEventListener('click', function () {
    if (!game) return;
    var rate = 44100;
    try { rate = sndStart(); } catch (e) { snd.note = 'Audio : ' + e.message; }
    try {
      initDisplay();
      am = new AmigaLib.Amiga({ adf: adf, audioRate: rate });
      am.cpu.mem.set(game, 0x30000);
      am.reset(0x30000, 0x7fffc, 0x2000);                         // état laissé par le wrapper : superviseur, interruptions autorisées
      am.mouseMode = mouseOn;
      el.ui.style.display = 'none'; el.pad.classList.add('on'); padSizes(); panels();
      layout(); running = true;
      var seen = null; try { seen = localStorage.getItem(HELP_KEY); } catch (e2) { /* ignoré */ }
      if (!seen) openHelp();
    } catch (e) { fatal(e); }
  });

  window.__dbg = { isPaused: function () { return paused; }, snd: snd, touchJoy: touchJoy, quickSave: quickSave, quickLoad: quickLoad, getAm: function () { return am; }, isRunning: function () { return running; } };   // diagnostics / tests
  setTimeout(function () { initAdf(); initCover(); registerSW(); }, 30);   // laisse l'interface s'afficher d'abord
})();
