// node test/test.mjs [refs|zips|neg]   ohne Angabe alles; die drei Teile sind unabhaengig und koennen parallel laufen.
// Liest ROMs und Referenzen nur aus den Nachbarprojekten.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = path.resolve(root, '..');
const load = f => vm.runInThisContext(fs.readFileSync(path.join(root, 'docs', f), 'utf8'), f);
['js/core.js', 'data/games.js', 'data/attract.js', 'data/boards.js', 'data/freeplay_patches.js'].forEach(load);
for (const f of fs.readdirSync(path.join(root, 'docs/base'))) load('base/' + f);
const L = globalThis.LRP, SLOT = 0x4000;

const only = process.argv[2]; let group = 'refs';
if (only && !['refs', 'zips', 'neg'].includes(only)) throw new Error('unbekannter Teil ' + only);
let ok = 0, fail = 0;
async function t(name, fn) {
  if (only && only !== group) return;
  try { await fn(); ok++; console.log('ok    ' + name); }
  catch (e) { fail++; console.log('FEHLER ' + name + '\n       ' + (e.stack || e)); }
}
const assert = (c, m) => { if (!c) throw new Error(m || 'assert'); };
async function throws(key, fn) {
  try { await fn(); } catch (e) { assert(e.key === key, 'erwartet ' + key + ', war ' + (e.key || e.stack)); return; }
  throw new Error('kein Fehler, erwartet ' + key);
}
const rd = (...p) => new Uint8Array(fs.readFileSync(path.join(P, ...p)));
const same = (a, b) => Buffer.compare(a, b) === 0;

const B80 = 'FPGA System80/FPGA_source/bin', B1 = 'FPGA System1/FPGA_source/bin';
const SD80 = 'FPGA System80/SD image (roms)', SD1 = 'FPGA System1/SD image (roms)';
const G = 'Soundboards/FPGA Soundboard GTB', BG = G + '/FPGA_Source/bin', SDG = G + '/SD image (roms)', Z80B = [G + '/Gosof80B/roms', G + '/Gosof80B/roms/SYS3/roms_Gruppe1'];
function image(file, count, SLOT = 0x4000) {
  const fd = fs.openSync(path.join(P, file), 'r'), b = Buffer.alloc(count * SLOT);
  fs.readSync(fd, b, 0, b.length, 660 * 512); fs.closeSync(fd);
  return Array.from({ length: count }, (_, n) => new Uint8Array(b.subarray(n * SLOT, (n + 1) * SLOT)));
}
const img80 = image('FPGA System80/GottFA80_SD_Image_v501_FP.img', 128);
const img1 = image('FPGA System1/GottFA1_SD_Image_v200.img', 16);
const full80 = new Map(img80.map((s, n) => [n, s]).filter(([, s]) => ![0, 0xFFFF].includes(s[0x3FFC] | s[0x3FFD] << 8)));
const full1 = new Map(img1.map((s, n) => [n, s]));
const imgG = image(G + '/Gosof_Image_v1.21.img', 55, 0x1000), fullG = new Map(imgG.map((s, n) => [n, s]));
const F80B = { '80B_ma766': ['gs766', 9], '80B_ma886_gen2': ['gs886g2', 5], '80B_ma886_gen3': ['gs886g3', 4], '80B_sys3_g1': ['gssys3', 8] };
const pool80B = new L.Pool();
for (const d of Z80B) for (const f of fs.readdirSync(path.join(P, d))) if (/\.zip$/.test(f)) await pool80B.add(f, rd(d, f));

// --- 1. bytegleich mit den _roms-Dateien ---
const walk = d => fs.readdirSync(path.join(P, d), { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]);
// v7.98 gibt es nur mit ROMs, ohne Basis kein Vergleich
const refs = [...walk(B80), ...walk(B1), ...walk(BG)].filter(f => /_roms\.(jic|bin)$/.test(f) && !/v7\.98_roms/.test(f));
for (const f of refs) {
  const b80 = Object.keys(F80B).find(k => f.includes('/' + k + '/'));
  const s2 = /HW_2\.0\/EP4CE10(_Gen3)?\//.exec(f);
  const fam = b80 ? F80B[b80][0] : f.startsWith(BG) ? 'gs80' : f.startsWith(B1) ? 'fa1' : s2 ? (s2[1] ? 'fa80s3' : 'fa80s2') : 'fa80';
  let slots = { fa1: full1, fa80: full80, fa80s2: full80, fa80s3: full80, gs80: fullG }[fam];
  // seit 01.01.2027 laesst make_flash_hex.ps1 die Slots ohne Spiel-ROM (11, 75) leer wie diese Seite
  if (fam.startsWith('fa80')) {
    const a = f.endsWith('.bin') ? rd(f) : L.jicArea(rd(f)), v = +/_v\d?(\d\d)_roms/.exec(f)[1];
    const neu = L.readSlot(fam, a, 11) === null;
    await t('Slots 11/75 leer ab x.x6/x.07 ' + path.basename(f), () => assert(neu === (L.readSlot(fam, a, 75) === null) && neu === (/HW_2\.0/.test(f) || (/v110|HW1\.x/.test(f) ? v >= 7 : v % 10 >= 6))));
    if (neu) slots = new Map([...full80].filter(([n]) => n !== 11 && n !== 75));
  }
  if (s2) for (const x of await L.checkSlots(fam, pool80B)) if (x.n >= 128) { await t(fam + ': Sound-ROMs Spiel ' + (x.n - 128), () => assert(x.status === 'ok')); slots.set(x.n, x.data); }
  // v7.99 laesst die Luecken der SD-Karte leer, spaetere Dateien enthalten dort das Fuellmaterial
  if (/v7\.99_roms/.test(f)) slots = new Map([...fullG].filter(([n]) => !same(imgG[n], imgG[29])));
  if (b80) {         // Gosof80B: gleich der ganze Weg aus den echten PinMAME-Zips
    const r = await L.checkSlots(fam, pool80B); slots = new Map(r.filter(x => x.status === 'ok').map(x => [x.n, x.data]));
    await t(fam + ': alle Spiele aus Zips', () => assert(r.length === F80B[b80][1] && slots.size === r.length, slots.size + ' von ' + F80B[b80][1]));
  }
  await t('bytegleich ' + path.basename(f), async () => {
    const base = f.endsWith('.bin') ? null : rd(f.replace('_roms', ''));
    assert(same(L.make(fam, slots, base), rd(f)), 'Abweichung');
    if (base) {
      assert(same(L.make(fam, slots, rd(f)), rd(f)), 'schon befuellte Basis');
      const i = await L.identify(rd(f)); assert(i.known && i.known.ok && i.hasRoms, 'Erkennung');
    }
  });
}
await t('Anzahl Referenzen (>= 57 jic, >= 4 bin)', () => {
  const j = refs.filter(f => f.endsWith('.jic')).length, b = refs.length - j;
  assert(j >= 57 && b >= 4, j + ' jic, ' + b + ' bin');
});

// --- 2. aus Zips ---
group = 'zips';
function zip(files, o = {}) {       // [[name, data]]
  const loc = [], cen = []; let off = 0;
  for (const [name, d] of files) {
    const n = Buffer.from(name), c = o.store ? Buffer.from(d) : zlib.deflateRawSync(d);
    const h = Buffer.alloc(30), k = Buffer.alloc(46);
    h.writeUInt32LE(0x04034B50, 0); k.writeUInt32LE(0x02014B50, 0);
    const m = o.method ?? (o.store ? 0 : 8), crc = parseInt(L.crc32(d), 16);
    for (const [b, x] of [[h, 4], [k, 6]]) {
      b.writeUInt16LE(o.flags || 0, x + 2); b.writeUInt16LE(m, x + 4); b.writeUInt32LE(crc, x + 10);
      b.writeUInt32LE(c.length, x + 14); b.writeUInt32LE(d.length, x + 18); b.writeUInt16LE(n.length, x + 22);
    }
    k.writeUInt32LE(off, 42);
    loc.push(h, n, c); cen.push(k, n); off += 30 + n.length + c.length;
  }
  const cs = Buffer.concat(cen), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054B50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10);
  e.writeUInt32LE(cs.length, 12); e.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...loc, cs, e]));
}
const source = new Map();      // crc -> Bytes, aus den lokalen ROM-Ordnern
for (const d of [SD80, SD80 + '/SB', SD1, SD1 + '/sound', SDG]) for (const e of fs.readdirSync(path.join(P, d), { withFileTypes: true })) {
  const st = e.isFile() && fs.statSync(path.join(P, d, e.name));
  if (!st || st.size > 8192) continue;
  const b = rd(d, e.name); source.set(L.crc32(b), b);
  if (/^u2u3_80a?\.bin$/.test(e.name)) for (const h of [b.slice(0, 4096), b.slice(4096)]) source.set(L.crc32(h), h);
}
source.set(L.crc32(rd(SD80, 'freeplay/Prom1_684Da.bin')), rd(SD80, 'freeplay/Prom1_684Da.bin'));

async function poolOf(fam) {
  const p = new L.Pool();
  for (const s of L.games[fam]) if (s.set) {
    const f = s.parts.filter(x => x.role !== 'attract').map((x, i) => [i + '_' + x.name, source.get(x.crc)]);
    assert(f.every(x => x[1]), 'Quelle fehlt: ' + s.n);
    await p.add(s.set + '_' + s.n + '.zip', zip(f, { store: s.n % 2 === 0 }));
  }
  return p;
}
const pools = {};
for (const [fam, img, expect] of [['fa1', img1, 16], ['fa80', img80, 123], ['gs80', imgG, 47]]) {
  await t('Zips -> Nutzbytes wie Referenz-Image ' + fam, async () => {
    pools[fam] = await poolOf(fam);
    const res = await L.checkSlots(fam, pools[fam]);
    const done = res.filter(r => r.data);
    assert(done.length === expect, done.length + ' Slots statt ' + expect + ', fehlt: ' + res.filter(r => !r.data).map(r => r.n));
    for (const r of done) {
      const used = new Uint8Array(r.data.length);
      for (const p of L.games[fam].find(s => s.n === r.n).parts) {
        used.fill(1, p.off, p.off + p.len);
        if (p.name === '437.snd' && fam === 'gs80') assert(r.status === 'warn' && r.notes[0].key === 'n_buck', 'Hinweis Buck Rogers');     // Image: NSND.BIN
        else assert(same(r.data.subarray(p.off, p.off + p.len), img[r.n].subarray(p.off, p.off + p.len)), 'Slot ' + r.n + ' ' + p.name);
      }
      r.data.forEach((x, i) => { if (!used[i]) assert(x === 0xFF, 'Fueller Slot ' + r.n); });
    }
    const slots = new Map(done.map(r => [r.n, r.data]));
    for (const b of L.boards.filter(b => b.fam === fam && b.kind !== 'sd')) L.make(fam, slots, b.kind === 'jic' ? await L.unpackBase(b.id) : null);
  });
}
await t('mitgelieferte Basis = Original-Release', async () => {
  const all = [...walk(B80), ...walk(B1), ...walk(BG)];
  for (const b of L.boards.filter(b => b.kind === 'jic')) {
    const d = await L.unpackBase(b.id), i = await L.identify(d);
    assert(i.known.fam === b.fam && !i.hasRoms, b.id);
    assert(all.some(f => f.endsWith('/' + b.file) && same(rd(f), d)), b.id);
  }
});
await t('echte PinMAME-Zips', async () => {
  const p = new L.Pool();
  for (const d of ['my_PINMAME', 'pinmame']) for (const f of fs.readdirSync(path.join(P, d)))
    if (/\.zip$/.test(f) && fs.statSync(path.join(P, d, f)).size < 5e6) await p.add(f, rd(d, f));
  for (const [fam, img] of [['fa1', img1], ['fa80', img80]]) {
    const r = await L.checkSlots(fam, p);
    console.log('       ' + fam + ': ' + r.filter(x => x.data).map(x => x.n + (x.status === 'warn' ? '!' : '')).join(' '));
    assert(r.filter(x => x.data).length > 2, 'zu wenige');
    for (const x of r) if (x.status === 'ok') for (const q of L.games[fam][x.n].parts)
      assert(same(x.data.subarray(q.off, q.off + q.len), img[x.n].subarray(q.off, q.off + q.len)), 'Slot ' + x.n);
  }
});
await t('Freeplay-Ersatz aus PinMAME-Sets, ohne Patches', async () => {
  const p = new L.Pool(), Z = SD80 + '/freeplay';
  for (const f of fs.readdirSync(path.join(P, Z))) if (/\.zip$/.test(f)) await p.add(f, rd(Z, f));
  for (const [c, b] of source) await p.take(b, c);
  const save = L.patches; L.patches = undefined;
  const r = await L.checkSlots('fa80', p); L.patches = save;
  const fp = r.filter(x => x.n >= 104 && x.n < 126), miss = fp.filter(x => !x.data).map(x => x.n);
  console.log('       ohne Ersatz-ROM hier: ' + miss.join(' '));
  assert(miss.length <= 2 && fp.filter(x => x.data).every(x => x.status === 'warn'), 'fehlt ' + miss);
  assert(r[64].data === null, 'Slot 64 darf ohne Patch nicht gebaut werden');
});

// --- 3. Negativtests ---
group = 'neg';
const jic = await L.unpackBase('fa80_p515');
const fix = d => { let c = 0xFFFF; for (let i = 0; i < d.length - 2; i++) { c ^= d[i]; for (let k = 0; k < 8; k++) c = c & 1 ? (c >> 1) ^ 0x8408 : c >> 1; } c ^= 0xFFFF; d[d.length - 2] = c & 255; d[d.length - 1] = c >> 8; return d; };
const mod = f => { const d = jic.slice(); f(d); return fix(d); };
await t('kein JIC', () => throws('e_jic_magic', () => L.parseJic(new Uint8Array(5000))));
await t('JIC abgeschnitten', () => throws('e_jic_cut', () => L.parseJic(jic.slice(0, 1e6))));
await t('JIC beschaedigt', () => throws('e_jic_crc', () => { const d = jic.slice(); d[5000] ^= 1; L.parseJic(d); }));
await t('falscher Chip', () => throws('e_jic_chip', () => L.parseJic(mod(d => { d[0x68 + 5] = 0x37; }))));
await t('Bitstream reicht in ROM-Bereich', () => throws('e_jic_overlap', () => L.parseJic(mod(d => { d[0x9D + 0x7FFF0] = 0; }))));
await t('EPCS4: Bitstream reicht in ROM-Bereich', async () => {
  const d = (await L.unpackBase('fa1_131')).slice(), i = L.parseJic(d); d[i.flash + 0x3FFF0] = 0;
  assert(i.chip === 'EP2C5' && i.rom === 0x40000 && L.famsFor(i).join() === 'fa1', 'Cyclone II'); await throws('e_jic_overlap', () => L.parseJic(fix(d)));
});
await t('Systeme fuer unbekannte Dateien', async () => {
  const f = async id => L.famsFor(L.parseJic(await L.unpackBase(id))).join();
  assert(await f('gs80_7') === 'gs80' && await f('fa1_431') === 'fa1,fa80,gs80' && await f('gs80_5') === 'fa1,fa80,gs80' && await f('gs80b_8') === 'fa1,fa80,gs80,gs766,gs886g2,gs886g3,gssys3', 'famsFor');
});
await t('EP4CE10: Systeme und Sound-Bereich', async () => {
  const b = await L.unpackBase('fa80_s565'), i = L.parseJic(b);
  assert(i.chip === 'EP4CE10' && L.famsFor(i).join() === 'fa80,fa80s2,fa80s3', i.chip);
  assert((await L.identify(b)).known.nosd === true, 'nosd');
  const s = new Map([[200, new Uint8Array(0x6000)]]);
  await throws('e_none', async () => L.make('fa80s2', s, b));          // Sound ohne Spiel
  const many = new Map(Array.from({ length: 128 }, (_, n) => [n, Uint8Array.from({ length: SLOT }, (_, k) => (k >> 11) * 31 + n + (k % 7) * (n + 1))]));
  await throws('e_too_big', async () => L.make('fa80s2', many, b));    // Bloecke duerfen nicht in den Sound-Bereich
});
await t('80B-Spiel ohne Sound-ROMs -> Hinweis', async () => {
  const p = new L.Pool(), s = L.games.fa80[43]; for (const q of s.parts) await p.take(source.get(q.crc), q.crc);
  const r = await L.checkSlots('fa80s2', p), x = r.find(q => q.n === 43);
  assert(x.data && x.status === 'warn' && x.notes.some(q => q.key === 'n_snd80b'), 'Hinweis fehlt');
  assert(!(await L.checkSlots('fa80', p)).find(q => q.n === 43).notes.some(q => q.key === 'n_snd80b'), 'nur HW 2.0 EP4CE10');
});
await t('ROM-Bereich zu gross fuer EPCS4', async () => throws('e_too_big', async () => L.make('gs886g2', new Map([[4, new Uint8Array(0x10000)]]), await L.unpackBase('gs80_7'))));
for (const f of ['Cyclone_IV_v3/GOSOF80_HW2.x_v2.103', 'Cyclone_IV_v4/GOSOF80_HW2.x_v3.103', 'Cyclone_10/GOSOF80_HW2.x_v4.103', 'HW3x_Cyclone_IV/GOSOF80_HW3.x_v6.103', 'HW4x_Cyclone_10/GOSOF80_HW4.x_v5.103'])
  await t('vor x.104 nur SD-Karte, wird abgelehnt: ' + f, () => throws('e_no_loader', () => L.identify(rd(BG, f + '.jic'))));
await t('Release ohne Flash-Lader', () => throws('e_no_loader', () => L.identify(rd(B80, '80S/HW_1.2/Cyclone_IV/GottFA80S_v535.jic'))));
await t('unbekanntes JIC wird gemeldet', async () => assert((await L.identify(mod(d => { d[0x9D + 0x1000] ^= 1; }))).known === null));
await t('leere Auswahl', () => throws('e_none', () => L.make('fa80', new Map(), jic)));
const g = L.games.fa80[0].parts.map(p => [p.name, source.get(p.crc)]);
const one = async (z, name = 'panthera.zip') => { const p = new L.Pool(); const a = await p.add(name, z); return { a, s: (await L.checkSlots('fa80', p))[0] }; };
await t('kaputtes Zip', async () => assert((await one(zip(g).slice(0, 3000))).a.error.key === 'e_zip'));
await t('Zip-Inhalt beschaedigt', async () => { const z = zip(g, { store: true }); z[100] ^= 1; const r = await one(z); assert(r.a.bad[0].key === 'w_corrupt' && r.s.status === 'missing'); });
await t('Zip verschluesselt', async () => assert((await one(zip(g, { flags: 1 }))).a.bad[0].key === 'w_encrypted'));
await t('unbekannte Kompression', async () => assert((await one(zip(g, { method: 14 }))).a.bad[0].key === 'w_method'));
await t('ROM veraendert', async () => {
  const h = g.map(([n, d], i) => { d = d.slice(); if (!i) d[7] ^= 1; return [n, d]; });
  const { s } = await one(zip(h)); assert(s.status === 'missing' && s.missing.length === 1 && s.found[0] === g[0][0]);
});
await t('falsche Groesse', async () => assert((await one(zip([[g[0][0], g[0][1].slice(0, 1000)], ...g.slice(1)]))).s.status === 'missing'));
await t('fremdes Spiel', async () => { const r = await one(zip([['xyz.rom', new Uint8Array(2048)]]), 'xyz.zip'); assert(r.a.used === 0 && r.s.status === 'none'); });
await t('Sound fehlt -> Warnung', async () => { const { s } = await one(zip(g.filter(x => x[0] !== '652.snd'))); assert(s.status === 'warn' && s.data && s.noSound.length === 1); });
await t('7z abgelehnt', async () => assert((await one(new Uint8Array(100), 'a.7z')).a.error.key === 'e_archive'));

// --- 4. keine ROMs in docs/ ---
await t('docs/ enthaelt keine ROM-Bytes', () => {
  const win = new Set();
  for (const [c, b] of source) if (L.wanted().has(c)) for (let i = 0; i + 24 <= b.length; i += 24) {
    const w = Buffer.from(b.subarray(i, i + 24)); if (new Set(w).size > 8) win.add(w.toString('latin1'));
  }
  const hay = [...Object.values(L.attract).map(x => Buffer.from(L.b64(x))), ...Object.values(L.patches).flatMap(p => p.runs.filter(r => r.length === 2).map(r => Buffer.from(r[1], 'hex')))];
  for (const h of hay) for (let i = 0; i + 24 <= h.length; i++) assert(!win.has(h.toString('latin1', i, i + 24)), 'ROM-Folge gefunden');
  assert(!walk(path.basename(root)).some(f => /\.(zip|cpu|snd|jic|bin|rom|img)$/i.test(f)), 'ROM-Datei im Projekt');
});
console.log(`\n${ok} ok, ${fail} Fehler`);
process.exit(fail ? 1 : 0);
