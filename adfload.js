'use strict';
/* adfload.js — prépare le jeu depuis l'image ADF fournie par l'utilisateur (aucune donnée du jeu n'est embarquée).
   1) lit le fichier "Speedball" dans le système de fichiers OFS de l'ADF,
   2) extrait le code du hunk 0 (exécutable AmigaDOS),
   3) exécute le décrunch ByteKiller du wrapper avec le CPU 68000 JS, checksum vérifié,
   4) renvoie le programme décompressé, à placer en $30000. */
(function (root) {
  const { M68k } = (typeof require !== 'undefined') ? require('./m68k.js') : root.M68kLib;
  const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

  function bstr(b, o) { const n = b[o]; let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(b[o + 1 + i]); return s; }
  function hashName(name) { // fonction de hachage OFS/FFS (non sensible à la casse)
    let h = name.length;
    for (let i = 0; i < name.length; i++) { let c = name.charCodeAt(i); if (c >= 97 && c <= 122) c -= 32; h = (h * 13 + c) & 0x7ff; }
    return h % 72;
  }
  function readOfsFile(adf, name) {
    if (adf.length !== 901120) throw new Error('Image ADF inattendue (taille ' + adf.length + ', attendu 901120).');
    const blk = n => adf.subarray(n * 512, n * 512 + 512);
    const root = blk(880);
    if (u32(root, 0) !== 2 || u32(root, 508) !== 1) throw new Error('Bloc racine AmigaDOS introuvable.');
    let ptr = u32(root, 24 + hashName(name) * 4);
    for (let guard = 0; ptr && guard < 64; guard++) {
      const h = blk(ptr);
      if (bstr(h, 512 - 80 + 0) === '' && false) break;
      const nm = bstr(h, 0x1b0);
      if (nm.toLowerCase() === name.toLowerCase()) {
        const size = u32(h, 0x144); const out = new Uint8Array(size); let pos = 0;
        let next = u32(h, 0x10);                                 // premier bloc de données (OFS)
        for (let g = 0; next && pos < size && g < 5000; g++) {
          const d = blk(next), dsz = u32(d, 12);
          out.set(d.subarray(24, 24 + dsz), pos); pos += dsz; next = u32(d, 16);
        }
        if (pos !== size) throw new Error('Fichier ' + name + ' tronqué dans l\'ADF.');
        return out;
      }
      ptr = u32(h, 0x1f0);                                       // chaînage de hachage
    }
    throw new Error('Fichier « ' + name + ' » absent de l\'ADF.');
  }
  function hunk0Code(exe) {
    let p = 0; const L = () => { const v = u32(exe, p); p += 4; return v; };
    if (L() !== 0x3f3) throw new Error('Exécutable AmigaDOS invalide.');
    for (let n = L(); n; n = L()) p += n * 4;
    const nh = L(); L(); L(); for (let i = 0; i < nh; i++) L();
    if ((L() & 0x3fffffff) !== 0x3e9) throw new Error('Premier hunk non-CODE.');
    const n = L(); return exe.slice(p, p + n * 4);
  }
  // Le wrapper : le décrunch ByteKiller est copié à $100 et exécuté depuis $124 jusqu'au saut en $30000.
  function decrunch(hunk) {
    const OFF = 0x9a, STUB = 0x1bf0 * 4, HDR = 0x1a6;
    if (hunk.length < OFF + STUB - 0x40 || u32(hunk, HDR) !== 0x6e60 || u32(hunk, HDR + 4) !== 0xae20)
      throw new Error('Version du jeu non reconnue (ce portage cible Speedball v1.10a Quartex).');
    const size = u32(hunk, HDR + 4);
    const cpu = new M68k({ ramSize: 0x80000 });
    cpu.mem.set(hunk.subarray(OFF, OFF + STUB), 0x100);
    cpu.w32(0, 0x7fffc); cpu.w32(4, 0x124); cpu.reset();
    let n = 0;
    while (cpu.pc !== 0x30000) { cpu.step(); if (++n > 5000000) throw new Error('Décrunch : boucle anormale.'); }
    if (cpu.d[5] !== 0) throw new Error('Décrunch : checksum invalide (image ADF corrompue ?).');
    return cpu.mem.slice(0x30000, 0x30000 + size);
  }
  function prepare(adf) { return decrunch(hunk0Code(readOfsFile(adf, 'Speedball'))); }

  const api = { prepare, readOfsFile, hunk0Code, decrunch };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AdfLoad = api;
})(typeof self !== 'undefined' ? self : this);
