'use strict';
/* m68k.js — interpréteur Motorola 68000 (jeu d'instructions complet, sans cycles exacts).
   Mémoire : RAM plate [0, ramSize) ; au-delà, callbacks hwRead(addr,size)/hwWrite(addr,size,val).
   Crochets : cpu.hooks.set(adresse, fn(cpu)->true si l'instruction est remplacée). */
(function (root) {
  const MASK = [0, 0xff, 0xffff, 0, 0xffffffff];
  const MSB = [0, 0x80, 0x8000, 0, 0x80000000];
  const s8 = v => (v << 24) >> 24;
  const s16 = v => (v << 16) >> 16;

  class M68k {
    constructor(opts) {
      opts = opts || {};
      this.ramSize = opts.ramSize || 0x100000;
      this.mem = new Uint8Array(this.ramSize);
      this.d = new Uint32Array(8);
      this.a = new Uint32Array(8);
      this.pc = 0; this.ipc = 0; this.usp = 0; this.ssp = 0;
      this.s = 1; this.t = 0; this.imask = 7;
      this.fx = 0; this.fn = 0; this.fz = 0; this.fv = 0; this.fc = 0;
      this.stopped = false;
      this.hooks = new Map();
      this.hookFlag = new Uint8Array(0x100000);
      this.hwRead = (a, sz) => 0;
      this.hwWrite = (a, sz, v) => {};
      this.icount = 0;
      this.ek = 0; this.ev = 0;
      this.onIllegal = null;
    }
    addHook(addr, fn) { this.hooks.set(addr, fn); if (addr < 0x100000) this.hookFlag[addr] = 1; }

    // ---------- mémoire ----------
    r8(a) { a &= 0xffffff; return a < this.ramSize ? this.mem[a] : this.hwRead(a, 1) & 0xff; }
    r16(a) {
      a &= 0xffffff;
      if (a + 1 < this.ramSize) return (this.mem[a] << 8) | this.mem[a + 1];
      return this.hwRead(a, 2) & 0xffff;
    }
    r32(a) {
      a &= 0xffffff;
      if (a + 3 < this.ramSize) { const m = this.mem; return ((m[a] << 24) | (m[a + 1] << 16) | (m[a + 2] << 8) | m[a + 3]) >>> 0; }
      return this.hwRead(a, 4) >>> 0;
    }
    w8(a, v) { a &= 0xffffff; if (a < this.ramSize) this.mem[a] = v; else this.hwWrite(a, 1, v & 0xff); }
    w16(a, v) {
      a &= 0xffffff;
      if (a + 1 < this.ramSize) { this.mem[a] = v >> 8; this.mem[a + 1] = v; } else this.hwWrite(a, 2, v & 0xffff);
    }
    w32(a, v) {
      a &= 0xffffff;
      if (a + 3 < this.ramSize) { const m = this.mem; m[a] = v >>> 24; m[a + 1] = v >>> 16; m[a + 2] = v >>> 8; m[a + 3] = v; }
      else this.hwWrite(a, 4, v >>> 0);
    }
    f16() { const v = this.r16(this.pc); this.pc = (this.pc + 2) >>> 0; return v; }
    f32() { const v = this.r32(this.pc); this.pc = (this.pc + 4) >>> 0; return v; }
    push16(v) { this.a[7] -= 2; this.w16(this.a[7], v); }
    push32(v) { this.a[7] -= 4; this.w32(this.a[7], v); }
    pop16() { const v = this.r16(this.a[7]); this.a[7] += 2; return v; }
    pop32() { const v = this.r32(this.a[7]); this.a[7] += 4; return v; }

    // ---------- registre d'état ----------
    getCCR() { return (this.fx << 4) | (this.fn << 3) | (this.fz << 2) | (this.fv << 1) | this.fc; }
    setCCR(v) { this.fx = (v >> 4) & 1; this.fn = (v >> 3) & 1; this.fz = (v >> 2) & 1; this.fv = (v >> 1) & 1; this.fc = v & 1; }
    getSR() { return (this.t << 15) | (this.s << 13) | (this.imask << 8) | this.getCCR(); }
    setS(n) {
      if (this.s === n) return;
      if (n) { this.usp = this.a[7]; this.a[7] = this.ssp; } else { this.ssp = this.a[7]; this.a[7] = this.usp; }
      this.s = n;
    }
    setSR(v) { this.setS((v >> 13) & 1); this.t = (v >> 15) & 1; this.imask = (v >> 8) & 7; this.setCCR(v); }
    reset() { this.s = 1; this.imask = 7; this.t = 0; this.a[7] = this.r32(0); this.ssp = this.a[7]; this.pc = this.r32(4); this.stopped = false; }

    exception(vec, pcPush) {
      const sr = this.getSR();
      this.setS(1); this.t = 0;
      this.push32(pcPush); this.push16(sr);
      this.pc = this.r32(vec * 4);
    }
    interrupt(level) {
      if (level !== 7 && level <= this.imask) return false;
      this.stopped = false;
      const sr = this.getSR();
      this.setS(1); this.t = 0; this.imask = level;
      this.push32(this.pc); this.push16(sr);
      this.pc = this.r32((24 + level) * 4);
      return true;
    }

    // ---------- conditions ----------
    cc(c) {
      switch (c) {
        case 0: return true; case 1: return false;
        case 2: return !this.fc && !this.fz; case 3: return !!(this.fc | this.fz);
        case 4: return !this.fc; case 5: return !!this.fc;
        case 6: return !this.fz; case 7: return !!this.fz;
        case 8: return !this.fv; case 9: return !!this.fv;
        case 10: return !this.fn; case 11: return !!this.fn;
        case 12: return this.fn === this.fv; case 13: return this.fn !== this.fv;
        case 14: return !this.fz && this.fn === this.fv; default: return !!this.fz || this.fn !== this.fv;
      }
    }

    // ---------- adresses effectives ----------
    idx(base) {
      const e = this.f16();
      const xn = (e & 0x8000) ? this.a[(e >> 12) & 7] : this.d[(e >> 12) & 7];
      const x = (e & 0x800) ? xn : s16(xn & 0xffff);
      return (base + x + s8(e & 0xff)) >>> 0;
    }
    ea(mode, reg, sz) {
      switch (mode) {
        case 0: this.ek = 0; this.ev = reg; return;
        case 1: this.ek = 1; this.ev = reg; return;
        case 2: this.ek = 2; this.ev = this.a[reg]; return;
        case 3: this.ek = 2; this.ev = this.a[reg]; this.a[reg] += (sz === 1 && reg === 7) ? 2 : sz; return;
        case 4: this.a[reg] -= (sz === 1 && reg === 7) ? 2 : sz; this.ek = 2; this.ev = this.a[reg]; return;
        case 5: { const d = s16(this.f16()); this.ek = 2; this.ev = (this.a[reg] + d) >>> 0; return; }
        case 6: this.ek = 2; this.ev = this.idx(this.a[reg]); return;
        default:
          switch (reg) {
            case 0: this.ek = 2; this.ev = s16(this.f16()) >>> 0; return;
            case 1: this.ek = 2; this.ev = this.f32(); return;
            case 2: { const b = this.pc; const d = s16(this.f16()); this.ek = 2; this.ev = (b + d) >>> 0; return; }
            case 3: { const b = this.pc; this.ek = 2; this.ev = this.idx(b); return; }
            case 4: this.ek = 3; this.ev = sz === 4 ? this.f32() : (sz === 2 ? this.f16() : this.f16() & 0xff); return;
            default: this.ek = 3; this.ev = 0; return;
          }
      }
    }
    rd(sz) {
      switch (this.ek) {
        case 0: return sz === 4 ? this.d[this.ev] : this.d[this.ev] & MASK[sz];
        case 1: return sz === 4 ? this.a[this.ev] : this.a[this.ev] & MASK[sz];
        case 2: return sz === 1 ? this.r8(this.ev) : sz === 2 ? this.r16(this.ev) : this.r32(this.ev);
        default: return this.ev;
      }
    }
    wr(sz, v) {
      switch (this.ek) {
        case 0: { const r = this.ev;
          if (sz === 4) this.d[r] = v; else if (sz === 2) this.d[r] = (this.d[r] & 0xffff0000) | (v & 0xffff);
          else this.d[r] = (this.d[r] & 0xffffff00) | (v & 0xff); return; }
        case 1: this.a[this.ev] = sz === 2 ? s16(v & 0xffff) : v; return;
        case 2: if (sz === 1) this.w8(this.ev, v); else if (sz === 2) this.w16(this.ev, v); else this.w32(this.ev, v); return;
        default: return;
      }
    }

    // ---------- ALU ----------
    nz(v, sz) { this.fn = (v & MSB[sz]) ? 1 : 0; this.fz = v === 0 ? 1 : 0; }
    logic(v, sz) { this.nz(v, sz); this.fv = 0; this.fc = 0; return v; }
    add(s, d, sz, x, isx) {
      const m = MASK[sz], ms = MSB[sz];
      const r = s + d + x;
      const res = (r & m) >>> 0;
      this.fc = this.fx = r > m ? 1 : 0;
      this.fv = ((~(s ^ d) & (s ^ res)) & ms) ? 1 : 0;
      this.fn = (res & ms) ? 1 : 0;
      if (isx) { if (res !== 0) this.fz = 0; } else this.fz = res === 0 ? 1 : 0;
      return res;
    }
    sub(s, d, sz, x, isx) {
      const m = MASK[sz], ms = MSB[sz];
      const res = ((d - s - x) & m) >>> 0;
      this.fc = this.fx = (s + x > d) ? 1 : 0;
      this.fv = (((s ^ d) & (res ^ d)) & ms) ? 1 : 0;
      this.fn = (res & ms) ? 1 : 0;
      if (isx) { if (res !== 0) this.fz = 0; } else this.fz = res === 0 ? 1 : 0;
      return res;
    }
    cmp(s, d, sz) {
      const m = MASK[sz], ms = MSB[sz];
      const res = ((d - s) & m) >>> 0;
      this.fc = s > d ? 1 : 0;
      this.fv = (((s ^ d) & (res ^ d)) & ms) ? 1 : 0;
      this.fn = (res & ms) ? 1 : 0; this.fz = res === 0 ? 1 : 0;
    }
    shift(type, left, cnt, val, sz) {
      const m = MASK[sz], ms = MSB[sz];
      let res = val, c = 0, v = 0, x = this.fx;
      for (let i = 0; i < cnt; i++) {
        switch (type) {
          case 0:
            if (left) { c = (res & ms) ? 1 : 0; const nr = ((res << 1) & m) >>> 0; if ((nr ^ res) & ms) v = 1; res = nr; }
            else { c = res & 1; res = (((res >>> 1) | (res & ms)) & m) >>> 0; }
            x = c; break;
          case 1:
            if (left) { c = (res & ms) ? 1 : 0; res = ((res << 1) & m) >>> 0; } else { c = res & 1; res = res >>> 1; }
            x = c; break;
          case 2:
            if (left) { c = (res & ms) ? 1 : 0; res = (((res << 1) | x) & m) >>> 0; x = c; }
            else { c = res & 1; res = ((res >>> 1) | (x ? ms : 0)) >>> 0; x = c; }
            break;
          default:
            if (left) { c = (res & ms) ? 1 : 0; res = (((res << 1) | c) & m) >>> 0; }
            else { c = res & 1; res = ((res >>> 1) | (c ? ms : 0)) >>> 0; }
        }
      }
      if (cnt === 0) { this.fc = type === 2 ? this.fx : 0; this.fv = 0; }
      else { this.fc = c; this.fv = v; if (type !== 3) this.fx = x; }
      this.nz(res, sz);
      return res;
    }
    bcdAdd(s, d) {
      let lo = (s & 0xf) + (d & 0xf) + this.fx; if (lo > 9) lo += 6;
      let res = lo + (s & 0xf0) + (d & 0xf0);
      this.fc = this.fx = res > 0x99 ? 1 : 0; if (this.fc) res -= 0xa0;
      res &= 0xff; this.fn = res >> 7; if (res) this.fz = 0; return res;
    }
    bcdSub(s, d) { // SBCD : d - s - X (formule de Musashi)
      let res = (d & 0xf) - (s & 0xf) - this.fx;
      if (res > 9) res -= 6;
      res += (d & 0xf0) - (s & 0xf0);
      this.fc = this.fx = res > 0x99 ? 1 : (res < 0 ? 1 : 0);
      if (res > 0x99 || res < 0) res += 0xa0;
      res &= 0xff; this.fn = res >> 7; if (res) this.fz = 0; return res;
    }
    nbcd(d) {
      let res = (0x9a - d - this.fx) & 0xff;
      if (res !== 0x9a) {
        if ((res & 0x0f) === 0xa) res = (res & 0xf0) + 0x10;
        res &= 0xff; this.fn = res >> 7; if (res) this.fz = 0; this.fc = this.fx = 1; return res;
      }
      this.fc = this.fx = 0; return 0;
    }

    // ---------- exécution ----------
    run(n) { let i = 0; while (i < n && !this.stopped) { this.step(); i++; } return i; }
    illegal(vec) { this.exception(vec || 4, this.ipc); }
    priv() { this.exception(8, this.ipc); }

    step() {
      let pc = this.pc;
      if (pc < 0x100000 && this.hookFlag[pc]) { const h = this.hooks.get(pc); if (h && h(this)) { this.icount++; return; } }
      this.ipc = pc;
      const ins = this.f16();
      this.icount++;
      const D = this.d, A = this.a;
      switch (ins >>> 12) {
        case 0: return this.g0(ins);
        case 1: case 2: case 3: {
          const sz = (ins >>> 12) === 1 ? 1 : (ins >>> 12) === 3 ? 2 : 4;
          this.ea((ins >> 3) & 7, ins & 7, sz); const v = this.rd(sz);
          const dm = (ins >> 6) & 7, dr = (ins >> 9) & 7;
          if (dm === 1) { A[dr] = sz === 2 ? s16(v) : v; return; }
          this.ea(dm, dr, sz); this.wr(sz, v); this.logic(v, sz); return;
        }
        case 4: return this.g4(ins);
        case 5: {
          const sz = (ins >> 6) & 3, mode = (ins >> 3) & 7, reg = ins & 7;
          if (sz === 3) {
            if (mode === 1) {
              const base = this.pc, disp = s16(this.f16());
              if (!this.cc((ins >> 8) & 15)) {
                const w = (D[reg] - 1) & 0xffff; D[reg] = (D[reg] & 0xffff0000) | w;
                if (w !== 0xffff) this.pc = (base + disp) >>> 0;
              }
            } else { this.ea(mode, reg, 1); this.wr(1, this.cc((ins >> 8) & 15) ? 0xff : 0); }
            return;
          }
          let q = (ins >> 9) & 7; if (q === 0) q = 8;
          const size = 1 << sz;
          if (mode === 1) { A[reg] = (ins & 0x100) ? A[reg] - q : A[reg] + q; return; }
          this.ea(mode, reg, size); const dv = this.rd(size);
          const r = (ins & 0x100) ? this.sub(q, dv, size, 0) : this.add(q, dv, size, 0);
          this.wr(size, r); return;
        }
        case 6: {
          const c = (ins >> 8) & 15; let disp = ins & 0xff; const base = this.pc;
          if (disp === 0) disp = s16(this.f16()); else disp = s8(disp);
          if (c === 1) { this.push32(this.pc); this.pc = (base + disp) >>> 0; return; }
          if (this.cc(c)) this.pc = (base + disp) >>> 0;
          return;
        }
        case 7: { const v = s8(ins & 0xff); D[(ins >> 9) & 7] = v; this.logic(v >>> 0, 4); return; }
        case 8: return this.g8(ins);
        case 9: return this.gAddSub(ins, true);
        case 0xa: return this.exception(10, this.ipc);
        case 0xb: return this.gB(ins);
        case 0xc: return this.gC(ins);
        case 0xd: return this.gAddSub(ins, false);
        case 0xe: return this.gE(ins);
        default: return this.exception(11, this.ipc);
      }
    }

    g0(ins) {
      const D = this.d, mode = (ins >> 3) & 7, reg = ins & 7;
      if (ins & 0x100) {
        if (mode === 1) { // MOVEP
          const dr = (ins >> 9) & 7, addr = (this.a[reg] + s16(this.f16())) >>> 0, op = (ins >> 6) & 7;
          if (op === 4) D[dr] = (D[dr] & 0xffff0000) | (this.r8(addr) << 8) | this.r8(addr + 2);
          else if (op === 5) D[dr] = ((this.r8(addr) << 24) | (this.r8(addr + 2) << 16) | (this.r8(addr + 4) << 8) | this.r8(addr + 6)) >>> 0;
          else if (op === 6) { this.w8(addr, D[dr] >> 8); this.w8(addr + 2, D[dr]); }
          else { this.w8(addr, D[dr] >>> 24); this.w8(addr + 2, D[dr] >>> 16); this.w8(addr + 4, D[dr] >>> 8); this.w8(addr + 6, D[dr]); }
          return;
        }
        return this.bitop(ins, D[(ins >> 9) & 7], mode, reg);
      }
      const t = (ins >> 9) & 7;
      if (t === 4) { const bit = this.f16(); return this.bitop(ins, bit, mode, reg); }
      if (t === 7) return this.illegal();
      const szc = (ins >> 6) & 3;
      if (szc === 3) return this.illegal();
      if (mode === 7 && reg === 4) { // vers CCR / SR
        if (t === 0 || t === 1 || t === 5) {
          const imm = this.f16();
          if (szc === 0) {
            let c = this.getCCR(); c = t === 0 ? c | imm : t === 1 ? c & imm : c ^ imm; this.setCCR(c & 0x1f);
          } else if (szc === 1) {
            if (!this.s) return this.priv();
            let r = this.getSR(); r = t === 0 ? r | imm : t === 1 ? r & imm : r ^ imm; this.setSR(r & 0xa71f);
          } else return this.illegal();
          return;
        }
      }
      const sz = 1 << szc;
      const imm = sz === 4 ? this.f32() : (sz === 2 ? this.f16() : this.f16() & 0xff);
      this.ea(mode, reg, sz);
      const dv = this.rd(sz);
      switch (t) {
        case 0: this.wr(sz, this.logic((dv | imm) >>> 0, sz)); break;
        case 1: this.wr(sz, this.logic((dv & imm) >>> 0, sz)); break;
        case 2: this.wr(sz, this.sub(imm, dv, sz, 0)); break;
        case 3: this.wr(sz, this.add(imm, dv, sz, 0)); break;
        case 5: this.wr(sz, this.logic((dv ^ imm) >>> 0, sz)); break;
        default: this.cmp(imm, dv, sz);
      }
    }
    bitop(ins, bitnum, mode, reg) {
      const op = (ins >> 6) & 3;
      let sz, bit;
      if (mode === 0) { sz = 4; bit = bitnum & 31; } else { sz = 1; bit = bitnum & 7; }
      this.ea(mode, reg, sz);
      const v = this.rd(sz);
      this.fz = ((v >>> bit) & 1) ? 0 : 1;
      if (op === 0) return;
      const m = (1 << bit) >>> 0;
      let r = op === 1 ? (v ^ m) : op === 2 ? (v & ~m) : (v | m);
      this.wr(sz, r >>> 0);
    }

    g4(ins) {
      const D = this.d, A = this.a, mode = (ins >> 3) & 7, reg = ins & 7;
      if ((ins & 0x1c0) === 0x1c0) { // LEA
        this.ea(mode, reg, 4); A[(ins >> 9) & 7] = this.ev; return;
      }
      if ((ins & 0x1c0) === 0x180) { // CHK
        this.ea(mode, reg, 2); const b = s16(this.rd(2)); const v = s16(D[(ins >> 9) & 7] & 0xffff);
        this.fz = v === 0 ? 1 : 0; this.fv = 0; this.fc = 0;
        if (v < 0) { this.fn = 1; return this.exception(6, this.pc); }
        if (v > b) { this.fn = 0; return this.exception(6, this.pc); }
        return;
      }
      const szc = (ins >> 6) & 3, sz = 1 << szc;
      switch ((ins >> 9) & 7) {
        case 0: // NEGX / MOVE from SR
          if (szc === 3) { this.ea(mode, reg, 2); this.wr(2, this.getSR()); return; }
          this.ea(mode, reg, sz); { const r = this.sub(this.rd(sz), 0, sz, this.fx, true); this.wr(sz, r); } return;
        case 1: // CLR
          if (szc === 3) return this.illegal();
          this.ea(mode, reg, sz); this.wr(sz, 0); this.fn = 0; this.fz = 1; this.fv = 0; this.fc = 0; return;
        case 2: // NEG / MOVE to CCR
          if (szc === 3) { this.ea(mode, reg, 2); this.setCCR(this.rd(2) & 0x1f); return; }
          this.ea(mode, reg, sz); { const r = this.sub(this.rd(sz), 0, sz, 0); this.wr(sz, r); } return;
        case 3: // NOT / MOVE to SR
          if (szc === 3) { if (!this.s) return this.priv(); this.ea(mode, reg, 2); this.setSR(this.rd(2)); return; }
          this.ea(mode, reg, sz); { const r = (~this.rd(sz) & MASK[sz]) >>> 0; this.wr(sz, this.logic(r, sz)); } return;
        case 4:
          if (szc === 0) { // NBCD
            this.ea(mode, reg, 1); this.wr(1, this.nbcd(this.rd(1))); return;
          }
          if (szc === 1) {
            if (mode === 0) { const v = ((D[reg] << 16) | (D[reg] >>> 16)) >>> 0; D[reg] = v; this.logic(v, 4); return; }
            this.ea(mode, reg, 4); A[7] -= 4; this.w32(A[7], this.ev); return; // PEA
          }
          if (mode === 0) { // EXT
            if (szc === 2) { const v = (D[reg] & 0xffff0000) | (s8(D[reg] & 0xff) & 0xffff); D[reg] = v; this.nz(D[reg] & 0xffff, 2); this.fv = 0; this.fc = 0; }
            else { const v = s16(D[reg] & 0xffff) >>> 0; D[reg] = v; this.logic(v, 4); }
            return;
          }
          return this.movemToMem(ins);
        case 5: // TST / TAS
          if (szc === 3) {
            if (ins === 0x4afc) return this.illegal();
            this.ea(mode, reg, 1); const v = this.rd(1); this.logic(v, 1); this.wr(1, v | 0x80); return;
          }
          this.ea(mode, reg, sz); this.logic(this.rd(sz), sz); return;
        case 6: return this.movemToReg(ins);
        default: return this.g4e(ins);
      }
    }
    movemToMem(ins) {
      const sz = (ins & 0x40) ? 4 : 2, mode = (ins >> 3) & 7, reg = ins & 7;
      const mask = this.f16(); const D = this.d, A = this.a;
      if (mode === 4) {
        let addr = A[reg];
        for (let i = 0; i < 16; i++) {
          if (mask & (1 << i)) {
            const r = 15 - i; // bit0 = A7 ... bit15 = D0
            const v = r < 8 ? D[r] : A[r - 8];
            addr = (addr - sz) >>> 0;
            if (sz === 2) this.w16(addr, v & 0xffff); else this.w32(addr, v);
          }
        }
        A[reg] = addr; return;
      }
      this.ea(mode, reg, sz); let addr = this.ev;
      for (let i = 0; i < 16; i++) if (mask & (1 << i)) {
        const v = i < 8 ? D[i] : A[i - 8];
        if (sz === 2) this.w16(addr, v & 0xffff); else this.w32(addr, v);
        addr = (addr + sz) >>> 0;
      }
    }
    movemToReg(ins) {
      const sz = (ins & 0x40) ? 4 : 2, mode = (ins >> 3) & 7, reg = ins & 7;
      const mask = this.f16(); const D = this.d, A = this.a;
      let addr;
      if (mode === 3) addr = A[reg]; else { this.ea(mode, reg, sz); addr = this.ev; }
      for (let i = 0; i < 16; i++) if (mask & (1 << i)) {
        const v = sz === 2 ? (s16(this.r16(addr)) >>> 0) : this.r32(addr);
        if (i < 8) D[i] = v; else A[i - 8] = v;
        addr = (addr + sz) >>> 0;
      }
      if (mode === 3) A[reg] = addr;
    }
    g4e(ins) {
      const A = this.a, mode = (ins >> 3) & 7, reg = ins & 7;
      if ((ins & 0xfff0) === 0x4e40) return this.exception(32 + (ins & 15), this.pc);
      if ((ins & 0xfff8) === 0x4e50) { this.push32(A[reg]); A[reg] = A[7]; A[7] += s16(this.f16()); return; }
      if ((ins & 0xfff8) === 0x4e58) { A[7] = A[reg]; A[reg] = this.pop32(); return; }
      if ((ins & 0xfff0) === 0x4e60) {
        if (!this.s) return this.priv();
        if (ins & 8) A[reg] = this.usp; else this.usp = A[reg]; return;
      }
      switch (ins) {
        case 0x4e70: if (!this.s) return this.priv(); return; // RESET
        case 0x4e71: return;
        case 0x4e72: if (!this.s) return this.priv(); this.setSR(this.f16()); this.stopped = true; return;
        case 0x4e73: if (!this.s) return this.priv(); { const sr = this.pop16(); const pc = this.pop32(); this.setSR(sr); this.pc = pc; } return;
        case 0x4e75: this.pc = this.pop32(); return;
        case 0x4e76: if (this.fv) this.exception(7, this.pc); return;
        case 0x4e77: this.setCCR(this.pop16() & 0x1f); this.pc = this.pop32(); return;
      }
      if ((ins & 0xffc0) === 0x4e80) { this.ea(mode, reg, 4); this.push32(this.pc); this.pc = this.ev; return; }
      if ((ins & 0xffc0) === 0x4ec0) { this.ea(mode, reg, 4); this.pc = this.ev; return; }
      return this.illegal();
    }

    g8(ins) {
      const D = this.d, mode = (ins >> 3) & 7, reg = ins & 7, dr = (ins >> 9) & 7, op = (ins >> 6) & 7;
      if (op === 3) { // DIVU
        this.ea(mode, reg, 2); const s = this.rd(2);
        if (s === 0) return this.exception(5, this.pc);
        const d = D[dr], q = Math.floor(d / s), r = d % s;
        if (q > 0xffff) { this.fv = 1; return; }
        D[dr] = ((r << 16) | q) >>> 0; this.fn = (q & 0x8000) ? 1 : 0; this.fz = q === 0 ? 1 : 0; this.fv = 0; this.fc = 0; return;
      }
      if (op === 7) { // DIVS
        this.ea(mode, reg, 2); const s = s16(this.rd(2));
        if (s === 0) return this.exception(5, this.pc);
        const d = D[dr] | 0; let q = Math.trunc(d / s); const r = d - q * s;
        if (q > 32767 || q < -32768) { this.fv = 1; return; }
        D[dr] = (((r & 0xffff) << 16) | (q & 0xffff)) >>> 0; this.fn = q < 0 ? 1 : 0; this.fz = q === 0 ? 1 : 0; this.fv = 0; this.fc = 0; return;
      }
      if (op === 4 && mode < 2) { // SBCD
        if (mode === 0) { D[dr] = (D[dr] & 0xffffff00) | this.bcdSub(D[reg] & 0xff, D[dr] & 0xff); }
        else { this.a[reg] -= (reg === 7 ? 2 : 1); const s = this.r8(this.a[reg]); this.a[dr] -= (dr === 7 ? 2 : 1); const d = this.r8(this.a[dr]); this.w8(this.a[dr], this.bcdSub(s, d)); }
        return;
      }
      const sz = 1 << (op & 3);
      if (op < 3) { this.ea(mode, reg, sz); const r = this.logic((this.rd(sz) | (this.dm(dr, sz))) >>> 0, sz); this.wr2d(dr, sz, r); }
      else { this.ea(mode, reg, sz); const r = this.logic((this.rd(sz) | (this.dm(dr, sz))) >>> 0, sz); this.wr(sz, r); }
    }
    dm(r, sz) { return sz === 4 ? this.d[r] : this.d[r] & MASK[sz]; }
    wr2d(dr, sz, v) {
      const D = this.d;
      if (sz === 4) D[dr] = v; else if (sz === 2) D[dr] = (D[dr] & 0xffff0000) | v; else D[dr] = (D[dr] & 0xffffff00) | v;
    }
    gAddSub(ins, isSub) {
      const D = this.d, A = this.a, mode = (ins >> 3) & 7, reg = ins & 7, dr = (ins >> 9) & 7, op = (ins >> 6) & 7;
      if (op === 3 || op === 7) { // SUBA / ADDA
        const sz = op === 3 ? 2 : 4; this.ea(mode, reg, sz); let v = this.rd(sz); if (sz === 2) v = s16(v);
        A[dr] = isSub ? A[dr] - v : A[dr] + v; return;
      }
      const sz = 1 << (op & 3);
      if (op >= 4 && mode < 2) { // SUBX / ADDX
        const x = this.fx;
        if (mode === 0) {
          const s = this.dm(reg, sz), d = this.dm(dr, sz);
          this.wr2d(dr, sz, isSub ? this.sub(s, d, sz, x, true) : this.add(s, d, sz, x, true));
        } else {
          const dec = (sz === 1 && reg === 7) ? 2 : sz; A[reg] -= dec; const s = sz === 1 ? this.r8(A[reg]) : sz === 2 ? this.r16(A[reg]) : this.r32(A[reg]);
          A[dr] -= (sz === 1 && dr === 7) ? 2 : sz; const ad = A[dr]; const d = sz === 1 ? this.r8(ad) : sz === 2 ? this.r16(ad) : this.r32(ad);
          const r = isSub ? this.sub(s, d, sz, x, true) : this.add(s, d, sz, x, true);
          if (sz === 1) this.w8(ad, r); else if (sz === 2) this.w16(ad, r); else this.w32(ad, r);
        }
        return;
      }
      this.ea(mode, reg, sz);
      if (op < 3) {
        const s = this.rd(sz), d = this.dm(dr, sz);
        this.wr2d(dr, sz, isSub ? this.sub(s, d, sz, 0) : this.add(s, d, sz, 0));
      } else {
        const d = this.rd(sz), s = this.dm(dr, sz);
        this.wr(sz, isSub ? this.sub(s, d, sz, 0) : this.add(s, d, sz, 0));
      }
    }
    gB(ins) {
      const D = this.d, A = this.a, mode = (ins >> 3) & 7, reg = ins & 7, dr = (ins >> 9) & 7, op = (ins >> 6) & 7;
      if (op === 3 || op === 7) {
        const sz = op === 3 ? 2 : 4; this.ea(mode, reg, sz); let v = this.rd(sz); if (sz === 2) v = s16(v) >>> 0;
        this.cmp(v, A[dr], 4); return;
      }
      const sz = 1 << (op & 3);
      if (op < 3) { this.ea(mode, reg, sz); this.cmp(this.rd(sz), this.dm(dr, sz), sz); return; }
      if (mode === 1) { // CMPM
        const rd1 = a => sz === 1 ? this.r8(a) : sz === 2 ? this.r16(a) : this.r32(a);
        const s = rd1(A[reg]); A[reg] += (sz === 1 && reg === 7) ? 2 : sz; const d = rd1(A[dr]); A[dr] += (sz === 1 && dr === 7) ? 2 : sz;
        this.cmp(s, d, sz); return;
      }
      this.ea(mode, reg, sz); const d = this.rd(sz);
      this.wr(sz, this.logic((d ^ (this.dm(dr, sz))) >>> 0, sz));
    }
    gC(ins) {
      const D = this.d, A = this.a, mode = (ins >> 3) & 7, reg = ins & 7, dr = (ins >> 9) & 7, op = (ins >> 6) & 7;
      if (op === 3) { this.ea(mode, reg, 2); const r = ((this.rd(2) * (D[dr] & 0xffff)) >>> 0); D[dr] = r; this.logic(r, 4); return; }
      if (op === 7) { this.ea(mode, reg, 2); const r = (s16(this.rd(2)) * s16(D[dr] & 0xffff)) >>> 0; D[dr] = r; this.logic(r, 4); return; }
      if (op === 4 && mode < 2) { // ABCD
        if (mode === 0) D[dr] = (D[dr] & 0xffffff00) | this.bcdAdd(D[reg] & 0xff, D[dr] & 0xff);
        else { A[reg] -= (reg === 7 ? 2 : 1); const s = this.r8(A[reg]); A[dr] -= (dr === 7 ? 2 : 1); const d = this.r8(A[dr]); this.w8(A[dr], this.bcdAdd(s, d)); }
        return;
      }
      if (op === 5 && mode === 0) { const t = D[dr]; D[dr] = D[reg]; D[reg] = t; return; }
      if (op === 5 && mode === 1) { const t = A[dr]; A[dr] = A[reg]; A[reg] = t; return; }
      if (op === 6 && mode === 1) { const t = D[dr]; D[dr] = A[reg]; A[reg] = t; return; }
      const sz = 1 << (op & 3);
      this.ea(mode, reg, sz);
      if (op < 3) { const r = this.logic((this.rd(sz) & (this.dm(dr, sz))) >>> 0, sz); this.wr2d(dr, sz, r); }
      else { const r = this.logic((this.rd(sz) & (this.dm(dr, sz))) >>> 0, sz); this.wr(sz, r); }
    }
    gE(ins) {
      const D = this.d, mode = (ins >> 3) & 7, reg = ins & 7, szc = (ins >> 6) & 3, left = (ins >> 8) & 1;
      if (szc === 3) {
        this.ea(mode, reg, 2); const type = (ins >> 9) & 3;
        const v = this.rd(2); this.wr(2, this.shift(type, left, 1, v, 2)); return;
      }
      const sz = 1 << szc, type = (ins >> 3) & 3;
      let cnt = (ins >> 9) & 7;
      if (ins & 0x20) cnt = D[cnt] & 63; else if (cnt === 0) cnt = 8;
      const v = this.dm(reg, sz);
      this.wr2d(reg, sz, this.shift(type, left, cnt, sz === 4 ? D[reg] : v, sz));
    }
  }
  const api = { M68k };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.M68kLib = api;
})(typeof self !== 'undefined' ? self : this);
