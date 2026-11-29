'use strict';
/* amiga.js — matériel Amiga minimal pour le portage de Speedball.
   Étape 1 : interruptions (Paula), CIA, lecteur de disquette (ADF -> pistes MFM AmigaDOS), boucle de frame.
   Étapes suivantes (dans l'ordre du RETEX §7.4) : blitter, copper, bitplanes, sprites, audio, entrées. */
(function (root) {
  const { M68k } = (typeof require !== 'undefined') ? require('./m68k.js') : root.M68kLib;

  // ---------- génération de piste MFM AmigaDOS à partir d'un ADF ----------
  const TRACK_WORDS = 6300;
  function clockify(w, prevLsb) {
    const prev = ((w >>> 1) | (prevLsb << 31)) >>> 0;
    const c = (~(prev | ((w << 1) >>> 0))) & 0xaaaaaaaa;
    return (w | c) >>> 0;
  }
  function mfmTrack(adf, trk) {
    const out = new Uint16Array(TRACK_WORDS).fill(0xaaaa);
    let n = 0, prevLsb = 0;
    const putRaw = w => { out[n++] = w & 0xffff; prevLsb = w & 1; };
    const putData = w => { const r = clockify(w >>> 0, prevLsb); out[n++] = r >>> 16; out[n++] = r & 0xffff; prevLsb = r & 1; };
    const putSplit = longs => { // moitié impaire puis moitié paire
      for (const L of longs) putData((L >>> 1) & 0x55555555);
      for (const L of longs) putData(L & 0x55555555);
    };
    for (let s = 0; s < 11; s++) {
      putRaw(0xaaaa); putRaw(0xaaaa); putRaw(0x4489); putRaw(0x4489);
      const info = ((0xff << 24) | (trk << 16) | (s << 8) | (11 - s)) >>> 0;
      putSplit([info]); putSplit([0, 0, 0, 0]);
      putData(0); putData(0); putData(0); putData(0);        // checksums (non vérifiées par le jeu)
      const base = (trk * 11 + s) * 512, longs = new Array(128);
      for (let i = 0; i < 128; i++) { const o = base + i * 4; longs[i] = ((adf[o] << 24) | (adf[o + 1] << 16) | (adf[o + 2] << 8) | adf[o + 3]) >>> 0; }
      putSplit(longs);
    }
    return out;
  }


  // RLE : octet de contrôle c<128 -> (c+1) octets littéraux ; c>=128 -> répétition (c-128+3) fois de l'octet suivant
  function rleEncode(src) {
    const out = []; let i = 0; const n = src.length;
    while (i < n) {
      let run = 1; while (i + run < n && run < 130 && src[i + run] === src[i]) run++;
      if (run >= 3) { out.push(128 + run - 3, src[i]); i += run; continue; }
      let j = i, lit = [];
      while (j < n && lit.length < 128) {
        let r = 1; while (j + r < n && r < 3 && src[j + r] === src[j]) r++;
        if (r >= 3) break; lit.push(src[j]); j++;
      }
      out.push(lit.length - 1); for (let k = 0; k < lit.length; k++) out.push(lit[k]); i = j;
    }
    return Uint8Array.from(out);
  }
  function rleDecode(src, size) {
    const out = new Uint8Array(size); let i = 0, o = 0;
    while (i < src.length && o < size) {
      const c = src[i++];
      if (c < 128) { for (let k = 0; k <= c; k++) out[o++] = src[i++]; } else { const v = src[i++], r = c - 128 + 3; for (let k = 0; k < r; k++) out[o++] = v; }
    }
    return out;
  }
  function toB64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x2000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x2000)); return btoa(s); }
  function fromB64(b) { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
  function packState(o) {
    const meta = JSON.stringify(Object.assign({}, o, { ram: null }));
    return meta + '\n' + toB64(rleEncode(o.ram));
  }
  function unpackState(str) {
    const k = str.indexOf('\n'); if (k < 0) throw new Error('sauvegarde illisible');
    const o = JSON.parse(str.slice(0, k)); o.ram = rleDecode(fromB64(str.slice(k + 1)), 0x80000);
    return o;
  }

  class Amiga {
    constructor(opts) {
      opts = opts || {};
      this.cpu = new M68k({ ramSize: 0x80000 });
      this.cpu.hwRead = (a, sz) => this.hwRead(a, sz);
      this.cpu.hwWrite = (a, sz, v) => this.hwWrite(a, sz, v);
      this.adf = opts.adf || null;
      this.log = opts.log || null;
      this.reg = new Uint16Array(0x100);          // registres custom écrits (par adresse/2)
      this.intreq = 0; this.intena = 0; this.dmacon = 0; this.adkcon = 0; this.irqLevel = 0;
      this.frame = 0; this.instrPerFrame = opts.instrPerFrame || 14000;
      // CIA
      this.ciaaPra = 0; this.ciaaIcrMask = 0; this.ciaaIcrData = 0; this.ciaaSdr = 0; this.ciaaCra = 0;
      this.ciabPrb = 0xff; this.ciabIcrData = 0; this.ciabReads = 0;
      this.joy1 = 0; this.fire1 = false; this.fire0 = false;
      this.mouseMode = false; this.mouseX = 0; this.mouseY = 0; this.mouseL = false; this.mouseR = false;
      // lecteur
      this.cyl = 0; this.side = 0; this.dskpt = 0; this.dsklenPrev = 0; this.dsksync = 0x4489; this.trackCache = new Map();
      this.stats = { dskReads: [], unknownW: new Map(), unknownR: new Map(), blits: 0, lineBlits: 0, hires: 0, ham: 0, dpf: 0 };
      // blitter
      this.bltcon0 = 0; this.bltcon1 = 0; this.bltafwm = 0xffff; this.bltalwm = 0xffff;
      this.bltpt = [0, 0, 0, 0]; /* A,B,C,D */ this.bltmod = [0, 0, 0, 0]; this.bltdat = [0, 0, 0, 0];
      // copper / affichage
      this.copLc = 0; this.copPc = 0; this.copHalt = false; this.copPage = 0; this.copWaitV = -1; this.copWaitH = 0; this.copWaitMaskV = 0xff; this.copWaitMaskH = 0xfe; this.copWaitWrap = false;
      this.bplpt = new Uint32Array(6); this.palette = new Uint16Array(32);
      this.FBW = 384; this.FBH = 312; this.FBX0 = 0x71; this.FBY0 = 0;
      this.fb = new Uint32Array(this.FBW * this.FBH); this.rgb = new Uint32Array(32).fill(0xff000000);
      this.lineBuf = [0, 1, 2, 3, 4, 5].map(() => new Uint16Array(64));
      this.VIS = { x0: 0x81 - 0x71, y0: 27, w: 320, h: 285 };   // zone visible (lores, lignes PAL 27..311)
      this.beamV = 0; this.beamH = 0; this.cpuCarry = 0; this.diwOn = false;
      // Paula
      this.aud = [0, 1, 2, 3].map(() => ({ lc: 0, len: 0, per: 124, vol: 0, ptr: 0, left: 0, cnt: 0, hi: true, word: 0, on: false, sample: 0 }));
      this.audRate = opts.audioRate || 44100; this.audCarry = 0; this.audFrac = 0;
      this.audL = new Float32Array(2048); this.audR = new Float32Array(2048); this.audN = 0; this.lpL = 0; this.lpR = 0;
      this.lowpass = opts.lowpass !== false;
    }
    reset(entry, sp, sr) {
      const c = this.cpu;
      c.w32(0, sp); c.w32(4, entry); c.reset(); c.setSR(sr === undefined ? 0x2000 : sr);
    }
    // ---------- interruptions ----------
    updateIrq() {
      const e = (this.intena & 0x4000) ? (this.intena & this.intreq & 0x3fff) : 0;
      let l = 0;
      if (e & 0x2000) l = 6; else if (e & 0x1800) l = 5; else if (e & 0x0780) l = 4;
      else if (e & 0x0070) l = 3; else if (e & 0x0008) l = 2; else if (e & 0x0007) l = 1;
      this.irqLevel = l;
    }
    setIntreq(bits) { this.intreq |= bits; this.updateIrq(); }
    // ---------- disque ----------
    track() { const t = this.cyl * 2 + this.side; let m = this.trackCache.get(t); if (!m) { m = mfmTrack(this.adf, t); this.trackCache.set(t, m); } return m; }
    diskDma(len) {
      const words = len & 0x3fff, write = (len & 0x4000) !== 0;
      if (write) { this.setIntreq(0x0002); return; }          // écriture ignorée (sauvegarde non gérée)
      const tr = this.track(); let pos = 0;
      if (this.adkcon & 0x0400) {                             // WORDSYNC : démarrer après le mot de synchro
        while (pos < TRACK_WORDS && tr[pos] !== this.dsksync) pos++;
        pos++;
      }
      const m = this.cpu.mem; let a = this.dskpt & 0x7fffe;
      for (let i = 0; i < words; i++) { const w = tr[(pos + i) % TRACK_WORDS]; m[a] = w >> 8; m[a + 1] = w & 255; a = (a + 2) & 0x7ffff; }
      this.stats.dskReads.push([this.cyl, this.side, this.dskpt, words]);
      this.setIntreq(0x0002);                                 // DSKBLK
    }
    // ---------- accès matériel ----------
    hwRead(a, sz) {
      if (a >= 0xdff000 && a < 0xe00000) {
        if (sz === 1) { const w = this.readCustom((a & 0x1fe)); return (a & 1) ? w & 0xff : w >> 8; }
        if (sz === 4) return ((this.readCustom(a & 0x1fe) << 16) | this.readCustom((a + 2) & 0x1fe)) >>> 0;
        return this.readCustom(a & 0x1fe);
      }
      if (a >= 0xbfd000 && a < 0xbff000) return this.readCia(a);
      if (a < 0xc00000 && this.log) { /* mémoire non présente */ }
      return 0;
    }
    hwWrite(a, sz, v) {
      if (a >= 0xdff000 && a < 0xe00000) {
        const off = a & 0x1fe;
        if (sz === 4) { this.writeCustom(off, v >>> 16); this.writeCustom((off + 2) & 0x1fe, v & 0xffff); }
        else if (sz === 2) this.writeCustom(off, v);
        else { const cur = this.reg[off >> 1]; this.writeCustom(off, (a & 1) ? ((cur & 0xff00) | v) : ((cur & 0xff) | (v << 8))); }
        return;
      }
      if (a >= 0xbfd000 && a < 0xbff000) return this.writeCia(a, v);
    }
    readCustom(off) {
      switch (off) {
        case 0x02: return this.dmacon & 0x07ff;
        case 0x04: return 0x0000 | ((this.beamV >> 8) & 1);                       // VPOSR (PAL OCS)
        case 0x06: return ((this.beamV & 0xff) << 8) | (this.beamH & 0xff);        // VHPOSR
        case 0x0a: return this.mouseMode ? (((this.mouseY & 255) << 8) | (this.mouseX & 255)) : this.joy1;   // JOY0DAT : souris virtuelle ou joystick
        case 0x0c: return this.joy1;                                               // JOY1DAT
        case 0x10: return this.adkcon;
        case 0x16: return (this.mouseMode && this.mouseR) ? 0xfb00 : 0xff00;      // POTGOR : bit 10 = bouton droit souris (actif bas)
        case 0x1a: return 0;
        case 0x1c: return this.intena;
        case 0x1e: return this.intreq;
        default: if (this.log) this.stats.unknownR.set(off, (this.stats.unknownR.get(off) || 0) + 1); return 0;
      }
    }
    writeCustom(off, v) {
      v &= 0xffff;
      this.reg[off >> 1] = v;
      switch (off) {
        case 0x20: this.dskpt = ((v << 16) | (this.dskpt & 0xffff)) >>> 0; return;
        case 0x22: this.dskpt = ((this.dskpt & 0xffff0000) | v) >>> 0; return;
        case 0x24:
          if ((v & 0x8000) && (this.dsklenPrev & 0x8000) && (this.dmacon & 0x0210) === 0x0210) this.diskDma(v);
          this.dsklenPrev = v; return;
        case 0x7e: this.dsksync = v; return;
        case 0x40: this.bltcon0 = v; return;
        case 0x42: this.bltcon1 = v; return;
        case 0x44: this.bltafwm = v; return;
        case 0x46: this.bltalwm = v; return;
        case 0x48: this.bltpt[2] = ((v << 16) | (this.bltpt[2] & 0xffff)) >>> 0; return;
        case 0x4a: this.bltpt[2] = ((this.bltpt[2] & 0xffff0000) | v) >>> 0; return;
        case 0x4c: this.bltpt[1] = ((v << 16) | (this.bltpt[1] & 0xffff)) >>> 0; return;
        case 0x4e: this.bltpt[1] = ((this.bltpt[1] & 0xffff0000) | v) >>> 0; return;
        case 0x50: this.bltpt[0] = ((v << 16) | (this.bltpt[0] & 0xffff)) >>> 0; return;
        case 0x52: this.bltpt[0] = ((this.bltpt[0] & 0xffff0000) | v) >>> 0; return;
        case 0x54: this.bltpt[3] = ((v << 16) | (this.bltpt[3] & 0xffff)) >>> 0; return;
        case 0x56: this.bltpt[3] = ((this.bltpt[3] & 0xffff0000) | v) >>> 0; return;
        case 0x58: this.blit(v); return;
        case 0x60: this.bltmod[2] = (v << 16) >> 16; return;   // C
        case 0x62: this.bltmod[1] = (v << 16) >> 16; return;   // B
        case 0x64: this.bltmod[0] = (v << 16) >> 16; return;   // A
        case 0x66: this.bltmod[3] = (v << 16) >> 16; return;   // D
        case 0x70: this.bltdat[2] = v; return;
        case 0x72: this.bltdat[1] = v; return;
        case 0x74: this.bltdat[0] = v; return;
        case 0x80: this.copLc = ((v << 16) | (this.copLc & 0xffff)) >>> 0; return;
        case 0x82: this.copLc = ((this.copLc & 0xffff0000) | v) >>> 0; return;
        case 0x88: this.copPc = this.copLc; this.copHalt = false; this.copWaitV = -1; return;
        case 0x96: this.dmacon = (v & 0x8000) ? (this.dmacon | (v & 0x7fff)) : (this.dmacon & ~v); this.audioDmaUpdate(); return;
        case 0x9a: this.intena = (v & 0x8000) ? (this.intena | (v & 0x7fff)) : (this.intena & ~v); this.updateIrq(); return;
        case 0x9c: this.intreq = (v & 0x8000) ? (this.intreq | (v & 0x7fff)) : (this.intreq & ~v); this.updateIrq(); return;
        case 0x9e: this.adkcon = (v & 0x8000) ? (this.adkcon | (v & 0x7fff)) : (this.adkcon & ~v); return;
        default:
          if (off >= 0xa0 && off < 0xe0 && (off & 0xf) < 0xc) {
            const ch = this.aud[(off - 0xa0) >> 4];
            switch (off & 0xf) {
              case 0: ch.lc = ((v << 16) | (ch.lc & 0xffff)) >>> 0; break;
              case 2: ch.lc = ((ch.lc & 0xffff0000) | v) >>> 0; break;
              case 4: ch.len = v; break;
              case 6: ch.per = v; break;
              case 8: ch.vol = v & 0x7f; break;
            }
            return;
          }
          if (off >= 0xe0 && off < 0xf8) { const p = (off - 0xe0) >> 2; this.bplpt[p] = (off & 2) ? ((this.bplpt[p] & 0xffff0000) | v) >>> 0 : ((v << 16) | (this.bplpt[p] & 0xffff)) >>> 0; return; }
          if (off >= 0x180 && off < 0x1c0) { const i = (off - 0x180) >> 1; this.palette[i] = v & 0xfff; this.rgb[i] = 0xff000000 | ((v & 0xf) * 17) << 16 | (((v >> 4) & 0xf) * 17) << 8 | (((v >> 8) & 0xf) * 17); return; }
          if (this.log) this.stats.unknownW.set(off, (this.stats.unknownW.get(off) || 0) + 1);
      }
    }
    // CIA : adresses $bfe001 (A, octets impairs), $bfd000 (B, octets pairs)
    readCia(a) {
      const regno = (a >> 8) & 0xf, isA = (a & 0x1000) === 0 && (a & 1) === 1 ? true : false;
      if (a & 1) { // CIA-A
        switch (regno) {
          case 0: { let v = 0xff;
            if (this.mouseMode ? this.mouseL : this.fire0) v &= ~0x40; if (this.fire1) v &= ~0x80;
            v &= ~0x20;                                   // /DSKRDY = 0 : prêt
            if (this.cyl === 0) v &= ~0x10;               // /TRACK0
            return v; }
          case 12: return this.ciaaSdr;
          case 13: { const v = this.ciaaIcrData; this.ciaaIcrData = 0; return v; }
          case 14: return this.ciaaCra;
          default: return 0;
        }
      }
      // CIA-B
      switch (regno) {
        case 0: return 0;
        case 1: return this.ciabPrb;
        case 13: { this.ciabReads++; return (this.ciabReads & 1) ? 0x10 : 0; }   // FLG : impulsion d'index
        default: return 0;
      }
    }
    writeCia(a, v) {
      const regno = (a >> 8) & 0xf;
      if (a & 1) {
        switch (regno) {
          case 13: this.ciaaIcrMask = (v & 0x80) ? (this.ciaaIcrMask | (v & 0x1f)) : (this.ciaaIcrMask & ~(v & 0x1f)); return;
          case 14: this.ciaaCra = v; return;
          case 12: this.ciaaSdr = v; return;
        }
        return;
      }
      if (regno === 1) {
        const old = this.ciabPrb; this.ciabPrb = v;
        if ((old & 1) && !(v & 1)) {                       // front descendant de /STEP : pas de tête
          if (v & 2) { if (this.cyl > 0) this.cyl--; } else if (this.cyl < 82) this.cyl++;
        }
        this.side = (v & 4) ? 0 : 1;                       // /SIDE : 0 = face supérieure
      }
    }

    // ---------- blitter (mode surface complet ; mode ligne signalé) ----------
    blit(size) {
      const h = (size >> 6) & 0x3ff || 1024, w = size & 0x3f || 64;
      const c0 = this.bltcon0, c1 = this.bltcon1, m = this.cpu.mem;
      this.stats.blits++;
      if (c1 & 1) { this.stats.lineBlits++; this.blitLine(h); this.setIntreq(0x40); return; }
      const useA = (c0 >> 11) & 1, useB = (c0 >> 10) & 1, useC = (c0 >> 9) & 1, useD = (c0 >> 8) & 1, lf = c0 & 0xff;
      const ash = c0 >>> 12, bsh = c1 >>> 12, desc = (c1 >> 1) & 1;
      const fillI = (c1 >> 3) & 1, fillE = (c1 >> 4) & 1, fci0 = (c1 >> 2) & 1, fill = (fillI || fillE) && desc;
      const rd = a => (m[a & 0x7ffff] << 8) | m[(a + 1) & 0x7ffff];
      let pa = this.bltpt[0] & 0x7fffe, pb = this.bltpt[1] & 0x7fffe, pc = this.bltpt[2] & 0x7fffe, pd = this.bltpt[3] & 0x7fffe;
      const [ma, mb, mc, md] = this.bltmod; const step = desc ? -2 : 2;
      const adat = this.bltdat[0], bdat = this.bltdat[1]; let cdat = this.bltdat[2];
      let lastD = 0;
      for (let y = 0; y < h; y++) {
        let aold = 0, bold = 0, fc = fci0;
        for (let x = 0; x < w; x++) {
          let a = useA ? rd(pa) : adat; if (useA) pa += step;
          if (x === 0) a &= this.bltafwm; if (x === w - 1) a &= this.bltalwm;
          let b = useB ? rd(pb) : bdat; if (useB) pb += step;
          if (useC) { cdat = rd(pc); pc += step; }
          let as, bs;
          if (!desc) { as = (((aold << 16) | a) >>> ash) & 0xffff; bs = (((bold << 16) | b) >>> bsh) & 0xffff; }
          else { as = ((((a << 16) | aold) >>> (16 - ash)) ) & 0xffff; bs = ((((b << 16) | bold) >>> (16 - bsh))) & 0xffff; }
          aold = a; bold = b;
          const A = as, B = bs, C = cdat;
          let d = ((lf & 0x80) ? (A & B & C) : 0) | ((lf & 0x40) ? (A & B & ~C) : 0) | ((lf & 0x20) ? (A & ~B & C) : 0) | ((lf & 0x10) ? (A & ~B & ~C) : 0)
            | ((lf & 0x08) ? (~A & B & C) : 0) | ((lf & 0x04) ? (~A & B & ~C) : 0) | ((lf & 0x02) ? (~A & ~B & C) : 0) | ((lf & 0x01) ? (~A & ~B & ~C) : 0);
          d &= 0xffff;
          if (fill) {
            let out = 0;
            for (let i = 0; i < 16; i++) { const bit = (d >> i) & 1; fc ^= bit; out |= ((fillE ? (bit ^ fc) : (bit | fc)) & 1) << i; }
            d = out;
          }
          lastD = d;
          if (useD) { m[pd & 0x7ffff] = d >> 8; m[(pd + 1) & 0x7ffff] = d & 255; pd += step; }
        }
        if (useA) pa += desc ? -ma : ma; if (useB) pb += desc ? -mb : mb; if (useC) pc += desc ? -mc : mc; if (useD) pd += desc ? -md : md;
      }
      this.bltpt[0] = pa >>> 0; this.bltpt[1] = pb >>> 0; this.bltpt[2] = pc >>> 0; this.bltpt[3] = pd >>> 0;
      this.bltdat[2] = cdat;
      this.setIntreq(0x40);                                   // BLIT
      this.blitWords = (this.blitWords || 0) + w * h;
    }
    blitLine(len) { /* mode ligne : à implémenter si le jeu l'utilise (compteur stats.lineBlits) */ }

    // ---------- copper (exécuté ligne par ligne) ----------
    copperLine(line) {
      if (this.copHalt) return;
      const c = this.cpu;
      for (let guard = 0; guard < 4000; guard++) {
        if (this.copWaitV >= 0) {                              // en attente d'une ligne
          if (line < this.copWaitV + 256 * this.copPage) return;
          if (this.copWaitV === 255 && this.copPage === 0 && this.copWaitWrap) { this.copPage = 1; this.copWaitWrap = false; }
          this.copWaitV = -1;
        }
        const ir1 = c.r16(this.copPc), ir2 = c.r16(this.copPc + 2);
        this.copPc = (this.copPc + 4) >>> 0;
        if (!(ir1 & 1)) { const reg = ir1 & 0x1fe; if (reg >= 0x80) this.writeCustom(reg, ir2); continue; }   // MOVE
        if (ir1 === 0xffff && ir2 === 0xfffe) { this.copHalt = true; return; }
        if (ir2 & 1) continue;                                 // SKIP ignoré
        const vp = ir1 >> 8;
        if (vp === 0xff && (ir1 & 0xfe) === 0xde) { this.copWaitV = 255; this.copWaitWrap = true; if (line >= 255) { this.copWaitV = -1; this.copPage = 1; this.copWaitWrap = false; continue; } return; }
        if (line >= vp + 256 * this.copPage) continue;         // position déjà dépassée
        this.copWaitV = vp; return;
      }
    }

    // ---------- rendu d'une ligne de bitplanes ----------
    renderLine(line) {
      const y = line - this.FBY0; if (y < 0 || y >= this.FBH) return;
      const r = this.reg, W = this.FBW, fb = this.fb, bg = this.rgb[0];
      const row = y * W;
      const bpu = (r[0x100 >> 1] >> 12) & 7, hires = (r[0x100 >> 1] >> 15) & 1;
      const diwstrt = r[0x8e >> 1], diwstop = r[0x90 >> 1];
      const vstart = diwstrt >> 8, vstop = (diwstop >> 8) | ((diwstop & 0x8000) ? 0 : 0x100);
      const hstart = diwstrt & 0xff, hstop = (diwstop & 0xff) | 0x100;
      for (let x = 0; x < W; x++) fb[row + x] = bg;
      if (line === vstart) this.diwOn = true;                // bascule verticale du DIW (égalité de ligne)
      if (line === vstop) this.diwOn = false;
      if (!((this.dmacon & 0x0300) === 0x0300) || bpu === 0 || !this.diwOn) return;
      if (hires) this.stats.hires++;
      if ((r[0x100 >> 1] >> 11) & 1) this.stats.ham++;
      if ((r[0x100 >> 1] >> 10) & 1) this.stats.dpf++;
      const ddfstrt = r[0x92 >> 1], ddfstop = r[0x94 >> 1];
      const words = hires ? (((ddfstop - ddfstrt) >> 2) + 2) : (((ddfstop - ddfstrt) >> 3) + 1);
      const m = this.cpu.mem, scroll = r[0x102 >> 1];
      const sc1 = scroll & 15, sc2 = (scroll >> 4) & 15;
      const mod1 = (r[0x108 >> 1] << 16) >> 16, mod2 = (r[0x10a >> 1] << 16) >> 16;
      const data = this.lineBuf;
      for (let p = 0; p < bpu; p++) {
        const base = this.bplpt[p] & 0x7fffe, arr = data[p];
        for (let i = 0; i < words; i++) { const a = (base + i * 2) & 0x7ffff; arr[i] = (m[a] << 8) | m[(a + 1) & 0x7ffff]; }
        this.bplpt[p] = (this.bplpt[p] + words * 2 + ((p & 1) ? mod2 : mod1)) >>> 0;
      }
      const off = hires ? 0 : 0x81 + 2 * (ddfstrt - 0x38);
      const xs = Math.max(hstart, this.FBX0), xe = Math.min(hstop, this.FBX0 + W);
      for (let hx = xs; hx < xe; hx++) {
        let dx = hx - off; if (dx < 0) continue; const wlim = words * 16;
        let idx = 0;
        for (let p = 0; p < bpu; p++) {
          const sx = dx - ((p & 1) ? sc2 : sc1); if (sx < 0 || sx >= wlim) continue;
          idx |= ((data[p][sx >> 4] >> (15 - (sx & 15))) & 1) << p;
        }
        fb[row + hx - this.FBX0] = this.rgb[idx & 31];
      }
    }


    // recopie la zone visible (320x285, RGBA) dans dst32 (Uint32Array de w*h)
    copyVisible(dst32) {
      const v = this.VIS, W = this.FBW;
      for (let y = 0; y < v.h; y++) { const o = (v.y0 + y) * W + v.x0; dst32.set(this.fb.subarray(o, o + v.w), y * v.w); }
    }

    setMouse(dx, dy, l, r) { this.mouseX = (this.mouseX + dx) & 255; this.mouseY = (this.mouseY + dy) & 255; this.mouseL = !!l; this.mouseR = !!r; }

    // ---------- sauvegarde / chargement d'état (entre deux trames) ----------
    saveState() {
      const c = this.cpu;
      return {
        ver: 1,
        cpu: { d: Array.from(c.d), a: Array.from(c.a), pc: c.pc, usp: c.usp, ssp: c.ssp, s: c.s, t: c.t, imask: c.imask,
          fx: c.fx, fn: c.fn, fz: c.fz, fv: c.fv, fc: c.fc, stopped: c.stopped, icount: c.icount },
        ram: c.mem.slice(0, 0x80000),
        reg: Array.from(this.reg), palette: Array.from(this.palette), bplpt: Array.from(this.bplpt),
        sc: { intreq: this.intreq, intena: this.intena, dmacon: this.dmacon, adkcon: this.adkcon, frame: this.frame, beamV: this.beamV, beamH: this.beamH,
          cpuCarry: this.cpuCarry, audCarry: this.audCarry, lpL: this.lpL, lpR: this.lpR, diwOn: this.diwOn,
          ciaaIcrMask: this.ciaaIcrMask, ciaaIcrData: this.ciaaIcrData, ciaaSdr: this.ciaaSdr, ciaaCra: this.ciaaCra, ciabPrb: this.ciabPrb, ciabIcrData: this.ciabIcrData, ciabReads: this.ciabReads,
          joy1: this.joy1, fire0: this.fire0, fire1: this.fire1, mouseX: this.mouseX, mouseY: this.mouseY,
          cyl: this.cyl, side: this.side, dskpt: this.dskpt, dsklenPrev: this.dsklenPrev, dsksync: this.dsksync,
          bltcon0: this.bltcon0, bltcon1: this.bltcon1, bltafwm: this.bltafwm, bltalwm: this.bltalwm,
          bltpt: Array.from(this.bltpt), bltmod: Array.from(this.bltmod), bltdat: Array.from(this.bltdat),
          copLc: this.copLc, copPc: this.copPc, copHalt: this.copHalt, copPage: this.copPage, copWaitV: this.copWaitV, copWaitWrap: this.copWaitWrap },
        aud: this.aud.map(a => Object.assign({}, a))
      };
    }
    loadState(o) {
      if (!o || o.ver !== 1) throw new Error('état de sauvegarde incompatible');
      const c = this.cpu, k = o.cpu;
      c.d.set(k.d); c.a.set(k.a); c.pc = k.pc; c.usp = k.usp; c.ssp = k.ssp; c.s = k.s; c.t = k.t; c.imask = k.imask;
      c.fx = k.fx; c.fn = k.fn; c.fz = k.fz; c.fv = k.fv; c.fc = k.fc; c.stopped = k.stopped; c.icount = k.icount;
      c.mem.set(o.ram.subarray(0, 0x80000), 0);
      this.reg.set(o.reg); this.palette.set(o.palette); this.bplpt.set(o.bplpt);
      for (let i = 0; i < 32; i++) { const v = this.palette[i]; this.rgb[i] = 0xff000000 | ((v & 0xf) * 17) << 16 | (((v >> 4) & 0xf) * 17) << 8 | (((v >> 8) & 0xf) * 17); }
      const sc = o.sc;
      for (const key in sc) { if (key === 'bltpt' || key === 'bltmod' || key === 'bltdat') continue; this[key] = sc[key]; }
      this.bltpt = Uint32Array.from(sc.bltpt); this.bltmod = sc.bltmod.slice(); this.bltdat = sc.bltdat.slice();
      for (let i = 0; i < 4; i++) Object.assign(this.aud[i], o.aud[i]);
      this.audN = 0; this.updateIrq();
    }

    // ---------- entrées ----------
    setJoy(l, r, u, d, fire) {
      this.joy1 = ((l ? 0x200 : 0) | (r ? 2 : 0) | (((l ? 1 : 0) ^ (u ? 1 : 0)) << 8) | (((r ? 1 : 0) ^ (d ? 1 : 0)))) & 0xffff;
      this.fire0 = this.fire1 = !!fire;
    }
    // clavier Amiga : rawcode 0..0x7f ; protocole CIA-A SDR (inversé, rotation d'un bit)
    keyEvent(raw, down) {
      const code = ((raw << 1) | (down ? 0 : 1)) & 0xff;
      this.ciaaSdr = (~code) & 0xff;
      this.ciaaIcrData |= 0x08;
      if (this.ciaaIcrMask & 0x08) { this.ciaaIcrData |= 0x80; this.setIntreq(0x0008); }
    }


    // ---------- Paula (audio DMA) ----------
    audioDmaUpdate() {
      const master = (this.dmacon & 0x200) !== 0;
      for (let i = 0; i < 4; i++) {
        const want = master && (this.dmacon & (1 << i)) !== 0, ch = this.aud[i];
        if (want && !ch.on) { ch.on = true; ch.left = 0; ch.cnt = 0; ch.hi = true; }
        else if (!want && ch.on) { ch.on = false; ch.sample = 0; }
      }
    }
    audioStep(cck) {
      const m = this.cpu.mem;
      for (let i = 0; i < 4; i++) {
        const ch = this.aud[i]; if (!ch.on) continue;
        ch.cnt -= cck;
        let guard = 0;
        while (ch.cnt <= 0 && guard++ < 8) {
          ch.cnt += ch.per < 16 ? 16 : ch.per;
          if (ch.hi) {
            if (ch.left === 0) { ch.ptr = ch.lc & 0x7fffe; ch.left = ch.len || 0x10000; }
            ch.word = (m[ch.ptr & 0x7ffff] << 8) | m[(ch.ptr + 1) & 0x7ffff]; ch.ptr += 2; ch.left--;
            if (ch.left === 0) this.setIntreq(0x80 << i);          // fin de tampon : interruption AUDx
            ch.sample = (ch.word >> 8) << 24 >> 24; ch.hi = false;
          } else { ch.sample = (ch.word & 255) << 24 >> 24; ch.hi = true; }
        }
      }
    }
    audioOut() {
      const a = this.aud; let l = 0, r = 0;
      const v = i => a[i].sample * (a[i].vol > 64 ? 64 : a[i].vol);
      l = v(0) + v(3); r = v(1) + v(2);
      l /= 16384; r /= 16384;
      if (this.lowpass) { this.lpL += 0.47 * (l - this.lpL); this.lpR += 0.47 * (r - this.lpR); l = this.lpL; r = this.lpR; }
      if (this.audN < this.audL.length) { this.audL[this.audN] = l * 0.9; this.audR[this.audN] = r * 0.9; this.audN++; }
    }

    // ---------- exécution ----------
    runFrame() {
      const c = this.cpu, LINES = 312;
      this.copPc = this.copLc; this.copHalt = false; this.copWaitV = -1; this.copPage = 0; this.diwOn = false;
      this.setIntreq(0x0020);                              // VERTB
      const per = this.instrPerFrame / LINES; this.audN = 0;
      for (let line = 0; line < LINES; line++) {
        this.beamV = line;
        this.copperLine(line);
        this.renderLine(line);
        this.audCarry += this.audRate / 15600; const na = this.audCarry | 0; this.audCarry -= na;
        for (let k = 0; k < na; k++) { this.audioStep(3546895 / this.audRate); this.audioOut(); }
        this.cpuCarry += per; let n = this.cpuCarry | 0; this.cpuCarry -= n;
        for (let i = 0; i < n; i++) {
          this.beamH = (i * 227 / n) | 0;
          if (this.irqLevel > c.imask) c.interrupt(this.irqLevel);
          c.step();
        }
      }
      this.frame++;
    }
  }
  const api = { Amiga, mfmTrack, TRACK_WORDS, packState, unpackState };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AmigaLib = api;
})(typeof self !== 'undefined' ? self : this);
