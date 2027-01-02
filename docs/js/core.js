// Kern ohne DOM: JIC, Zip, Slots, Pruefungen. Laeuft im Browser und in Node (test/).
// Vorlage: scripts/make_flash_hex*.ps1 und Flash_ROM.vhd von GottFA1, GottFA80 und Gosof80.
var LRP = globalThis.LRP = globalThis.LRP || {};
LRP.base = LRP.base || {};

(function () {
  'use strict';
  const BLK = 0x800, DIRBLK = 2, DIRMAX = 0x180000 / BLK, SND = 0x170000 - 0x80000;
  // Flash-Baustein -> Groesse und Beginn des ROM-Bereichs, dazu die FPGAs, die ihn nutzen
  const CHIPS = { EPCS16: { size: 0x200000, rom: 0x80000, fpga: ['EP4CE6', '10CL006Y', 'EP4CE10'] }, EPCS4: { size: 0x80000, rom: 0x40000, fpga: ['EP2C5', 'EP4CE6'] } };
  // Spielauswahl: slots = Plaetze, slot = Byte je Spiel, dip = Schalter. empty = so erkennt das Board leere Plaetze
  const blank = s => s.every(x => x === 0xFF);
  const FAM = {
    fa1: { slots: 16, slot: 0x4000, dip: 4, empty: s => s[0] === 0xFF },
    fa80: { slots: 128, slot: 0x4000, dip: 6, dir: DIRMAX, empty: s => s[0x3FFC] === 0xFF && s[0x3FFD] === 0xFF },
    // GottFA80S HW 2.0, EP4CE10: dazu ab SND die Sound-ROMs der 80B-Spiele, in LRP.games als n = 128 + Spiel
    fa80s2: { slots: 128, slot: 0x4000, dip: 6, dir: SND / BLK, empty: s => s[0x3FFC] === 0xFF && s[0x3FFD] === 0xFF },
    fa80s3: { slots: 128, slot: 0x4000, dip: 6, dir: SND / BLK, empty: s => s[0x3FFC] === 0xFF && s[0x3FFD] === 0xFF },
    gs80: { slots: 64, slot: 0x1000, dip: 6, bank: 'S2', empty: blank },
    gs766: { slots: 64, slot: 0x6000, dip: 6, bank: 'S1', empty: blank },
    gs886g2: { slots: 24, slot: 0x10000, dip: 6, bank: 'S1', empty: blank },
    gs886g3: { slots: 24, slot: 0x10000, dip: 6, bank: 'S1', empty: blank },
    gssys3: { slots: 24, slot: 0x10000, dip: 6, bank: 'S1', empty: blank }
  };
  LRP.FAM = FAM;
  const sounds = fam => LRP.games[fam].filter(s => s.at !== undefined);
  // welche Systeme kommen fuer eine unbekannte Datei in Frage?
  LRP.famsFor = i => i.epcs === 'EPCS4' ? [i.chip === 'EP2C5' ? 'fa1' : 'gs80'] : i.chip === 'EP4CE10' ? ['fa80', 'fa80s2', 'fa80s3'] : Object.keys(FAM).filter(f => (!FAM[f].dir || FAM[f].dir === DIRMAX) && (i.chip === 'EP4CE6' || f === 'gs80' || !FAM[f].bank));

  // Fehler mit uebersetzbarem Schluessel
  class LrpError extends Error {
    constructor(key, ...args) { super(key + (args.length ? ': ' + args.join(', ') : '')); this.key = key; this.args = args; }
  }
  LRP.Error = LrpError;

  // --- Pruefsummen -------------------------------------------------------------------
  const T32 = new Uint32Array(256), T16 = new Uint16Array(256), REV = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let a = i, b = i, r = 0;
    for (let k = 0; k < 8; k++) {
      a = a & 1 ? (a >>> 1) ^ 0xEDB88320 : a >>> 1;
      b = b & 1 ? (b >>> 1) ^ 0x8408 : b >>> 1;
      if (i >> k & 1) r |= 0x80 >> k;
    }
    T32[i] = a; T16[i] = b; REV[i] = r;
  }
  const hex8 = n => (n >>> 0).toString(16).padStart(8, '0');
  function crc32(d) { let c = ~0; for (let i = 0; i < d.length; i++) c = (c >>> 8) ^ T32[(c ^ d[i]) & 255]; return hex8(~c); }
  function crc16(d, n) { let c = 0xFFFF; for (let i = 0; i < n; i++) c = (c >>> 8) ^ T16[(c ^ d[i]) & 255]; return c ^ 0xFFFF; }
  async function digest(alg, d) {
    if (!globalThis.crypto || !crypto.subtle) throw new LrpError('e_crypto');
    return [...new Uint8Array(await crypto.subtle.digest(alg, d))].map(x => x.toString(16).padStart(2, '0')).join('');
  }
  LRP.crc32 = crc32; LRP.digest = digest;
  const equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  // --- JIC -----------------------------------------------------------------------------
  // Kopf 12 Byte, dann Records (Tag u16, Laenge u32, little endian). Letzter Record: CRC.
  LRP.parseJic = function (d) {
    if (d.length < 1000 || d[0] !== 0x4A || d[1] !== 0x49 || d[2] !== 0x43 || d[3] !== 0) throw new LrpError('e_jic_magic');
    const v = new DataView(d.buffer, d.byteOffset, d.length), r = {};
    let o = 12;
    while (o < d.length) {
      if (o + 6 > d.length) throw new LrpError('e_jic_cut');
      const tag = v.getUint16(o, true), len = v.getUint32(o + 2, true);
      o += 6;
      if (o + len > d.length) throw new LrpError('e_jic_cut');
      r[tag] = { off: o, len };
      o += len;
    }
    const str = t => r[t] ? String.fromCharCode(...d.subarray(r[t].off, r[t].off + r[t].len)).replace(/\0.*$/s, '') : '?';
    if (!r[28] || !r[8] || r[8].len !== 2 || r[8].off + 2 !== d.length) throw new LrpError('e_jic_cut');
    const chip = str(2), epcs = str(27);
    if (!Object.values(CHIPS).some(c => c.fpga.includes(chip))) throw new LrpError('e_jic_chip', chip);
    const c = Object.hasOwn(CHIPS, epcs) ? CHIPS[epcs] : null;
    if (!c || !c.fpga.includes(chip) || r[28].len !== c.size + 12) throw new LrpError('e_jic_epcs', epcs);
    const { rom, size } = c;
    if (crc16(d, d.length - 2) !== v.getUint16(d.length - 2, true)) throw new LrpError('e_jic_crc');
    const flash = r[28].off + 12;
    // der Bitstream muss vor dem ROM-Bereich enden; 0xFF davor ist die Reserve
    let end = rom;
    while (end > 0 && d[flash + end - 1] === 0xFF) end--;
    if (end === 0) throw new LrpError('e_jic_empty');
    if (end > rom - 0x1000) throw new LrpError('e_jic_overlap');
    let hasRoms = false;
    for (let i = rom; i < size; i++) if (d[flash + i] !== 0xFF) { hasRoms = true; break; }
    return { chip, epcs, flash, rom, size, bitstreamEnd: end, hasRoms };
  };

  // Board ueber den Bitstream erkennen - klappt auch bei schon befuellten Dateien
  LRP.identify = async function (d) {
    const info = LRP.parseJic(d);
    info.sha = await digest('SHA-256', d.slice(info.flash, info.flash + info.rom));
    info.known = LRP.ident[info.sha] || null;
    if (info.known && !info.known.ok) throw new LrpError('e_no_loader', info.known.file);
    return info;
  };

  LRP.buildJic = function (d, area) {
    const { flash, rom, size } = LRP.parseJic(d);
    if (area.length > size - rom) throw new LrpError('e_too_big');
    const out = d.slice();
    out.fill(0xFF, flash + rom, flash + size);
    for (let i = 0; i < area.length; i++) out[flash + rom + i] = REV[area[i]];
    const c = crc16(out, out.length - 2);
    out[out.length - 2] = c & 255; out[out.length - 1] = c >> 8;
    return out;
  };
  LRP.jicArea = function (d) {
    const { flash, rom, size } = LRP.parseJic(d);
    return d.slice(flash + rom, flash + size).map(x => REV[x]);
  };

  // --- ROM-Bereich: slots = Map(Nummer -> Bytes) ------------------------------------
  LRP.buildArea = function (fam, slots) {
    const nums = [...slots.keys()].filter(n => n < FAM[fam].slots).sort((a, b) => a - b), { dir: max } = FAM[fam];
    if (!max) {
      const { slot } = FAM[fam];
      const a = new Uint8Array((fam === 'fa1' ? 16 : nums[nums.length - 1] + 1) * slot).fill(0xFF);
      for (const n of nums) a.set(slots.get(n), n * slot);
      return a;
    }
    const dir = new Uint8Array(DIRBLK * BLK).fill(0xFF), blocks = [], index = new Map();
    for (const n of nums) for (let c = 0; c < 8; c++) {
      const p = slots.get(n).subarray(c * BLK, (c + 1) * BLK), key = crc32(p);
      const cand = index.get(key) || [];
      let b = cand.find(k => equal(blocks[k], p));
      if (b === undefined) { b = blocks.length; blocks.push(p); cand.push(b); index.set(key, cand); }
      dir[n * 16 + c * 2] = (b + DIRBLK) >> 8; dir[n * 16 + c * 2 + 1] = (b + DIRBLK) & 255;
    }
    if (DIRBLK + blocks.length > max) throw new LrpError('e_too_big');
    const snd = sounds(fam).filter(s => slots.has(s.n));
    const a = new Uint8Array(Math.max((DIRBLK + blocks.length) * BLK, ...snd.map(s => s.at + s.size))).fill(0xFF);
    a.set(dir);
    blocks.forEach((p, i) => a.set(p, (DIRBLK + i) * BLK));
    for (const s of snd) a.set(slots.get(s.n), s.at);
    return a;
  };

  // liest einen Slot so, wie es Flash_ROM.vhd tut; null = leer (Board meldet Fehler)
  LRP.readSlot = function (fam, a, n) {
    const { slot, empty, dir, slots } = FAM[fam];
    if (n >= slots) { const { at, size } = LRP.games[fam].find(x => x.n === n), s = a.subarray(at, at + size); return s.length === size && !blank(s) ? s : null; }
    if (!dir) { const s = a.subarray(n * slot, (n + 1) * slot); return s.length === slot && !empty(s) ? s : null; }
    const out = new Uint8Array(slot).fill(0xFF);
    for (let c = 0; c < 8; c++) {
      const b = a[n * 16 + c * 2] << 8 | a[n * 16 + c * 2 + 1];
      if (b < DIRBLK || b >= dir) return null;
      out.set(a.subarray(b * BLK, (b + 1) * BLK), c * BLK);
    }
    return empty(out) ? null : out;
  };

  LRP.verify = function (fam, slots, area, src, result) {
    if (result) {
      const { flash, rom, size } = LRP.parseJic(result);
      if (!equal(src.subarray(0, flash + rom), result.subarray(0, flash + rom))) throw new LrpError('e_verify', 'bitstream');
      const tail = flash + size;
      if (!equal(src.subarray(tail, src.length - 2), result.subarray(tail, result.length - 2))) throw new LrpError('e_verify', 'trailer');
      area = LRP.jicArea(result);
    }
    for (const n of [...Array(FAM[fam].slots).keys(), ...sounds(fam).map(s => s.n)]) {
      const got = LRP.readSlot(fam, area, n), want = slots.get(n);
      if (want ? !got || !equal(got, want) : got) throw new LrpError('e_verify', 'slot ' + n);
    }
  };

  // --- Zip -------------------------------------------------------------------------------
  const ROMSIZE = new Set([512, 1024, 2048, 4096, 8192, 32768]);
  async function inflate(d, size) {
    const rs = new Blob([d]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const out = new Uint8Array(size); let n = 0;
    for (;;) {
      const { done, value } = await rs.read();
      if (done) break;
      if (n + value.length > size) { rs.cancel().catch(() => {}); throw new Error('size'); }
      out.set(value, n); n += value.length;
    }
    if (n !== size) throw new Error('size');
    return out;
  }
  // Liefert {files:[{name,size,crc,data}], bad:[{name,key}]}; data nur bei bekannten ROMs.
  LRP.readZip = async function (d, wanted) {
    const v = new DataView(d.buffer, d.byteOffset, d.length);
    let e = d.length - 22;
    while (e >= 0 && e > d.length - 65558 && v.getUint32(e, true) !== 0x06054B50) e--;
    if (e < 0 || v.getUint32(e, true) !== 0x06054B50) throw new LrpError('e_zip');
    const count = v.getUint16(e + 10, true);
    let o = v.getUint32(e + 16, true);
    const files = [], bad = [];
    for (let i = 0; i < count; i++) {
      if (o + 46 > d.length || v.getUint32(o, true) !== 0x02014B50) throw new LrpError('e_zip');
      const flags = v.getUint16(o + 8, true), method = v.getUint16(o + 10, true), crc = hex8(v.getUint32(o + 16, true));
      const csize = v.getUint32(o + 20, true), size = v.getUint32(o + 24, true);
      const nl = v.getUint16(o + 28, true), xl = v.getUint16(o + 30, true), cl = v.getUint16(o + 32, true), lo = v.getUint32(o + 42, true);
      const name = new TextDecoder().decode(d.subarray(o + 46, o + 46 + nl));
      o += 46 + nl + xl + cl;
      if (name.endsWith('/')) continue;
      const f = { name: name.split(/[\\/]/).pop(), size, crc, data: null };
      files.push(f);
      if (!ROMSIZE.has(size) || !wanted.has(crc)) continue;
      try {
        if (flags & 1) { bad.push({ name: f.name, key: 'w_encrypted' }); continue; }
        if (lo + 30 > d.length || v.getUint32(lo, true) !== 0x04034B50) throw new Error('local');
        const s = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true);
        if (s + csize > d.length) throw new Error('cut');
        const raw = d.subarray(s, s + csize);
        if (method !== 0 && method !== 8) { bad.push({ name: f.name, key: 'w_method' }); continue; }
        const x = method === 0 ? raw.slice() : await inflate(raw, size);
        if (x.length !== size || crc32(x) !== crc) throw new Error('crc');
        f.data = x;
      } catch (err) { bad.push({ name: f.name, key: 'w_corrupt' }); }
    }
    return { files, bad };
  };

  // --- ROM-Vorrat --------------------------------------------------------------------------
  // alle CRCs, die irgendein Slot braucht -> {sha1, len}
  LRP.wanted = function () {
    const w = new Map();
    for (const f in LRP.games) for (const s of LRP.games[f])
      for (const p of [...s.parts, ...(s.alt ? s.alt.parts : [])]) if (p.role !== 'attract')
        for (const x of [p, ...(p.or || [])]) w.set(x.crc, { sha1: x.sha1, len: p.len });
    return w;
  };

  LRP.Pool = class {
    constructor() { this.roms = new Map(); this.archives = []; this.wanted = LRP.wanted(); }
    async take(data, crc) {
      const w = this.wanted.get(crc);
      if (!w || w.len !== data.length || await digest('SHA-1', data) !== w.sha1) return false;
      this.roms.set(crc, data); return true;
    }
    // eine Datei aufnehmen (Zip oder einzelnes ROM)
    async add(name, d) {
      const a = { name, set: name.replace(/\.[^.]*$/, '').toLowerCase(), used: 0, files: [], bad: [], error: null };
      this.archives = this.archives.filter(x => x.name !== name);
      this.archives.push(a);
      try {
        if (d.length > 3 && d[0] === 0x50 && d[1] === 0x4B) {
          const z = await LRP.readZip(d, this.wanted);
          a.bad = z.bad;
          for (const f of z.files) {
            const ok = f.data !== null && await this.take(f.data, f.crc);
            if (f.data && !ok) a.bad.push({ name: f.name, key: 'w_sha' });
            if (ok) a.used++;
            a.files.push({ name: f.name, crc: f.crc, size: f.size, ok });
          }
        } else if (/\.(zip)$/i.test(name)) throw new LrpError('e_zip');
        else if (/\.(7z|rar)$/i.test(name)) throw new LrpError('e_archive');
        else {
          const crc = crc32(d), ok = ROMSIZE.has(d.length) && await this.take(d, crc);
          if (ok) a.used++;
          a.files.push({ name, crc, size: d.length, ok });
        }
      } catch (err) { if (!(err instanceof LrpError)) throw err; a.error = err; }
      return a;
    }
  };

  // --- Slots zusammensetzen -------------------------------------------------------------------
  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  LRP.b64 = b64;
  async function applyPatch(id, base) {
    const p = (LRP.patches || {})[id];
    if (!p) return null;
    const out = base.slice();
    for (const [off, x, len] of p.runs) {
      if (len) out.set(base.subarray(x, x + len), off);        // im Original verschobener Code
      else for (let i = 0; i < x.length; i += 2) out[off + i / 2] = parseInt(x.substr(i, 2), 16);
    }
    if (crc32(out) !== id || await digest('SHA-1', out) !== p.sha1) throw new LrpError('e_patch', id);
    return out;
  }
  async function assemble(pool, parts, size) {
    const r = { data: new Uint8Array(size).fill(0xFF), missing: [], noSound: [], notes: [], have: 0, patch: false };
    for (const p of parts) {
      let d;
      if (p.role === 'attract') d = b64(LRP.attract[p.crc]);
      else {
        d = pool.roms.get(p.crc);
        if (!d) for (const x of p.or || []) if ((d = pool.roms.get(x.crc))) { r.notes.push({ key: 'n_other', args: [x.name, p.name] }); break; }
        // System- und Sound-Chips teilen sich viele Spiele, sie zaehlen nicht als "geladen"
        if (d && (p.role === 'game' || p.len === 8192)) r.have++;
        if (d && p.patch) { d = await applyPatch(p.patch, d); if (!d) { r.patch = true; r.missing.push(p); continue; } }
      }
      if (d) r.data.set(d, p.off);
      else (p.role === 'snd' ? r.noSound : r.missing).push(p);
    }
    return r;
  }
  // Status je Slot: ok | warn | missing | none | reserved
  LRP.checkSlots = async function (fam, pool) {
    const out = [];
    for (const s of LRP.games[fam]) {
      const size = s.size || FAM[fam].slot, snd = s.at !== undefined;
      const res = { n: s.n, title: s.title, set: s.set, status: 'none', missing: [], noSound: [], notes: [], data: null, found: [] };
      out.push(res);
      if (s.reserved) { res.status = 'reserved'; continue; }
      let r = s.parts.length ? await assemble(pool, s.parts, size) : null;
      if ((!r || r.missing.length) && s.alt) {
        const a = await assemble(pool, s.alt.parts, size);
        if (!a.missing.length) { a.notes.push({ key: 'n_alt', args: [s.alt.set] }); r = a; }
        else if (!r) { r = a; res.set = s.alt.set; }
        else if (r.patch) res.set = s.alt.set;
      }
      Object.assign(res, { missing: r.missing, noSound: r.noSound, notes: r.notes });
      if (r.missing.length) {
        res.status = r.have ? 'missing' : 'none';
        const z = pool.archives.find(a => a.set === s.set);
        if (z) { res.status = 'missing'; res.found = z.files.filter(f => !f.ok && ROMSIZE.has(f.size)).map(f => f.name); }
        continue;
      }
      if (s.note) r.notes.push({ key: s.note, args: [] });
      if (snd ? blank(r.data) : FAM[fam].empty(r.data) || FAM[fam].dir && !(r.data[0x3FFC] | r.data[0x3FFD])) throw new LrpError('e_vector', s.n);
      res.data = r.data;
      res.status = r.noSound.length || r.notes.length ? 'warn' : 'ok';
    }
    // Spiel ist da, seine 80B-Sound-ROMs fehlen: laeuft, aber stumm
    for (const q of out) if (q.n >= FAM[fam].slots && !q.data) for (const r of out)
      if (r.data && r.n % 64 === q.n - 128) { r.status = 'warn'; r.notes.push({ key: 'n_snd80b', args: [q.missing.map(p => p.name).join(', ')] }); }
    return out;
  };

  LRP.unpackBase = async function (id) {
    const s = new Blob([b64(LRP.base[id])]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  };
  // kompletter Lauf: bauen und zuruecklesen. base = null -> roher ROM-Bereich (.bin)
  LRP.make = function (fam, slots, base) {
    if (![...slots.keys()].some(n => n < FAM[fam].slots)) throw new LrpError('e_none');
    const area = LRP.buildArea(fam, slots);
    const out = base ? LRP.buildJic(base, area) : area;
    LRP.verify(fam, slots, area, base, base ? out : null);
    return out;
  };
})();
