// Oberflaeche. Dateiinhalte und -namen kommen nur ueber textContent in die Seite.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const S = { lang: 'en', model: '', board: null, base: null, info: null, pool: new LRP.Pool(), res: null, busy: 0, boardErr: null, out: null };
  const store = { get: () => { try { return localStorage.getItem('lrp_lang'); } catch (e) { return null; } }, set: v => { try { localStorage.setItem('lrp_lang', v); } catch (e) { /* egal */ } } };
  const want = store.get() || (navigator.language || 'en').slice(0, 2);
  S.lang = LRP.text[want] ? want : 'en';

  const t = (k, ...a) => (LRP.text[S.lang][k] || LRP.text.en[k] || k).replace(/\{(\d)\}/g, (_, i) => a[i] ?? '');
  const err = e => e instanceof LRP.Error ? t(e.key, ...e.args) : String(e && e.message || e);
  function el(tag, cls, text) { const x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined) x.textContent = text; return x; }
  const line = (cls, text) => el('div', 'msg ' + cls, text);
  const ROMSETS = r => r.set ? [r.set + '.zip', ...(r.set === 'pnkpntrs' ? ['pnkpnthr.zip'] : []), ...(r.set === 'cavemane' ? ['caveman.zip'] : [])].join(', ') : '';

  // --- Ablauf: Aktionen laufen nacheinander ---
  let queue = Promise.resolve();
  function run(fn) {
    S.busy++; S.out = null; render();
    queue = queue.then(fn).catch(e => { console.error(e); S.out = { err: e }; }).finally(() => { S.busy--; render(); });
    return queue;
  }
  async function recheck() { S.res = S.board ? await LRP.checkSlots(S.board.fam, S.pool) : null; }

  function loadScript(src) {
    return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new LRP.Error('e_base')); document.head.append(s); });
  }
  const pickBoard = id => run(async () => {
    S.board = S.base = S.info = S.boardErr = S.pending = null;
    const b = LRP.boards.find(x => x.id === id);
    try {
      if (b && b.kind === 'jic') {
        if (!LRP.base[id]) await loadScript('base/' + id + '.js?v=' + b.v);
        S.base = await LRP.unpackBase(id); S.info = await LRP.identify(S.base);
      }
      S.board = b || null;
    } catch (e) { S.boardErr = e; S.base = null; }
    await recheck();
  });
  const ownJic = file => run(async () => {
    S.board = S.base = S.info = S.boardErr = S.pending = null; S.model = ''; $('variant').value = ''; $('fam').value = '';
    try {
      const d = new Uint8Array(await file.arrayBuffer());
      S.info = await LRP.identify(d); S.base = d;
      const k = S.info.known;
      S.board = { id: 'own', kind: 'jic', own: true, fam: k ? k.fam : '', file: file.name, title: k ? k.title : '', nosd: !!(k && k.nosd) };
      if (!k) {
        S.pending = S.board; S.board = null; S.fams = LRP.famsFor(S.info);
        if (S.fams.length === 1) S.board = { ...S.pending, fam: S.fams[0] };
      }
    } catch (e) { S.boardErr = e; S.base = S.info = null; }
    await recheck();
  });
  $('fam').onchange = () => run(async () => { const f = $('fam').value; S.board = f && S.pending ? { ...S.pending, fam: f } : null; await recheck(); });

  const addRoms = files => run(async () => {
    for (const f of files) {
      $('romMsg').replaceChildren(line('muted', t('reading', f.name)));
      if (f.size > 64e6 || !(/\.(zip|7z|rar)$/i.test(f.name) || f.size <= 32768)) continue;
      try { await S.pool.add(f.name, new Uint8Array(await f.arrayBuffer())); }
      catch (e) { if (e instanceof LRP.Error) throw e; S.pool.archives.push({ name: f.name, set: '', used: 0, files: [], bad: [], error: new LRP.Error('e_read') }); }
    }
    await recheck();
  });
  $('clear').onclick = () => run(async () => { S.pool = new LRP.Pool(); await recheck(); });

  // --- Ausgabe ---
  const outName = () => S.board.kind === 'bin' ? S.board.file + '_roms.bin' : S.board.file.replace(/(_roms)?\.jic$/i, '') + '_roms.jic';
  function save(name, data) {
    const a = document.createElement('a'), u = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
    a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 60000);
  }
  $('go').onclick = () => run(async () => {
    await new Promise(r => setTimeout(r, 20));      // "Arbeite" anzeigen lassen
    const slots = new Map(S.res.filter(r => r.data).map(r => [r.n, r.data]));
    const d = LRP.make(S.board.fam, slots, S.base);
    save(outName(), d);
    S.out = { name: outName(), count: [...slots.keys()].filter(isGame).length, sha: await LRP.digest('SHA-256', d) };
  });
  const detail = r => [
    ...(r.missing.length ? [t('missing', [...r.missing, ...r.noSound].map(p => p.name + (p.patch ? ' (' + t('fp') + ')' : '')).join(', '))] : []),
    ...(r.found.length ? [t('found', r.found.join(', '))] : []),
    ...(r.noSound.length && !r.missing.length ? [t('nosound', r.noSound.map(p => p.name).join(', '))] : []),
    ...r.notes.map(n => t(n.key, ...n.args))];
  $('log').onclick = () => {
    const l = ['LISY ROM Pusher ' + new Date().toISOString(), 'Board: ' + S.board.title + ' ' + S.board.file];
    if (S.info) l.push('Chip: ' + S.info.chip + ', Bitstream SHA-256: ' + S.info.sha);
    if (S.out && S.out.name) l.push('Output: ' + S.out.name + ', SHA-256: ' + S.out.sha);
    l.push('', ...S.res.filter(r => r.status !== 'none').map(r => String(r.n).padStart(3) + '  ' + r.title + '  [' + t('st_' + r.status) + ']  ' + (r.data ? 'crc32 ' + LRP.crc32(r.data) + '  ' : '') + detail(r).join('; ')));
    l.push('', ...S.pool.archives.map(a => a.name + ': ' + (a.error ? err(a.error) : t('a_ok', a.used)) + a.bad.map(b => '; ' + t(b.key, b.name)).join('')));
    save('lisy_rom_pusher.txt', l.join('\r\n'));
  };

  // --- Anzeige ---
  function dip(n, count) {
    const d = el('span', 'dip'); let s = '';
    for (let i = 0; i < count; i++) { const on = n >> i & 1; s += (i + 1) + (on ? ' on ' : ' off '); d.append(el('i', on ? 'on' : '')); }
    d.title = s.trim(); d.setAttribute('role', 'img'); d.setAttribute('aria-label', s.trim());
    return d;
  }
  const isGame = n => n < LRP.FAM[S.board.fam].slots;       // darueber: 80B-Sound-ROMs (GottFA80S HW 2.0)
  const variants = () => LRP.boards.filter(b => b.board === S.model);
  // Gosof80 HW 2.x bis 4.x (EPCS16): SD-Karte hat Vorrang, HW 5.x (EPCS4) hat keine
  const gosofSd = () => S.board && S.board.fam === 'gs80' && S.info && S.info.epcs === 'EPCS16';
  function howto(b) {
    if (b.nosd) return t('how_nosd');
    if (gosofSd()) return t('how_gssd');
    const bank = LRP.FAM[b.fam].bank;
    if (!bank) return t(b.kind === 'bin' ? 'how_bin' : 'how_jic');
    return [t('how_gs', bank), ...(b.fam === 'gs80' || b.fam === 'gs766' ? [] : [t('how_u1')]), ...(b.fam === 'gssys3' ? [t('how_sys3')] : [])].join(' ');
  }
  function render() {
    document.documentElement.lang = S.lang;
    document.querySelectorAll('[data-t]').forEach(x => { x.textContent = t(x.dataset.t); });
    document.querySelectorAll('[data-lang]').forEach(x => x.setAttribute('aria-pressed', x.dataset.lang === S.lang));
    document.querySelectorAll('.manual').forEach(x => { x.href = t('manual_url'); });
    $('nopatch').hidden = !!LRP.patches;
    // Auswahl in zwei Stufen: Platine, dann Variante (= Datei)
    $('board').replaceChildren(new Option(t('choose'), ''), ...[['g_sys1', f => f === 'fa1'], ['g_sys80', f => f.startsWith('fa80')], ['g_sound', f => f.startsWith('gs')]].map(([k, hit]) => {
      const g = document.createElement('optgroup'); g.label = t(k);
      g.append(...[...new Set(LRP.boards.filter(b => hit(b.fam)).map(b => b.board))].map(b => new Option(b, b))); return g;
    }));
    $('board').value = S.model;
    const cur = $('variant').value;
    $('variant').replaceChildren(new Option(t(S.model ? 'choose' : 'choose1'), ''), ...variants().map(b => {
      const o = new Option(b.variant + ' – ' + (b.kind === 'jic' ? b.file : b.kind === 'bin' ? '.bin' : t('sdonly')), b.id); o.disabled = b.kind === 'sd'; return o;
    }));
    $('variant').value = cur; $('variant').disabled = !S.model;
    if ($('variant').selectedIndex < 0) $('variant').value = '';
    const fc = $('fam').value;
    $('fam').replaceChildren(new Option('', ''), ...(S.fams || []).map(f => new Option(t('f_' + f), f)));
    $('fam').value = S.board && S.board.own ? S.board.fam : fc;
    // 1
    const own = S.board && S.board.own || !S.board && S.pending && S.info;
    $('ownFam').hidden = !(S.info && !S.info.known);
    const bm = [];
    if (S.boardErr) bm.push(line('bad', err(S.boardErr)));
    if (own && S.info) bm.push(line('', t('own', (S.board || S.pending).file)));
    if (S.info && S.info.known) bm.push(line('ok', t('j_ok', S.info.known.title, S.info.known.file)));
    if (S.info && !S.info.known) bm.push(line('warn', t('j_unknown', S.info.chip)));
    if (S.info && S.info.hasRoms) bm.push(line('warn', t('j_roms')));
    $('boardMsg').replaceChildren(...bm);
    // 2
    const ar = S.pool.archives, probs = ar.filter(a => a.error || a.bad.length);
    if (!S.busy) $('romMsg').replaceChildren(...(ar.length ? [line(probs.length ? 'warn' : 'ok', t('arch', ar.length, ar.filter(a => a.used).length))] : []),
      ...probs.map(a => line('bad', a.name + ': ' + [a.error && err(a.error), ...a.bad.map(b => t(b.key, b.name))].filter(Boolean).join(', '))));
    $('romDetails').hidden = $('clear').hidden = !ar.length;
    $('romList').replaceChildren(...ar.map(a => line(a.used ? '' : 'muted', a.name + ': ' + (a.used ? t('a_ok', a.used) : t('a_none')))));
    // 3
    const res = S.res || [], rows = res.filter(r => $('all').checked || r.status !== 'none' && r.status !== 'reserved');
    const games = res.filter(r => isGame(r.n)), ready = games.filter(r => r.data).length;
    $('sum').replaceChildren(line(ready ? 'ok' : 'muted', S.board && ar.length ? t('sum', ready, games.filter(r => r.status !== 'reserved').length, games.filter(r => r.status === 'missing').length) : t('sum0')));
    $('games').hidden = !rows.length;
    $('dipHead').textContent = 'DIP' + (S.board && S.board.nosd ? ' S6' : S.board && LRP.FAM[S.board.fam].bank && !gosofSd() ? ' ' + LRP.FAM[S.board.fam].bank : '');
    $('games').tBodies[0].replaceChildren(...rows.map(r => {
      const tr = el('tr'), snd = !isGame(r.n), fp = !snd && S.board.fam.startsWith('fa80') && r.n >= 64, num = snd ? r.n - 128 : fp ? r.n - 64 : r.n;
      const a = el('td', 'num', num + (fp ? ' · ' + t('fp') : snd ? ' · ' + t('snd') : '')), b = el('td'), c = el('td', '', r.title), d = el('td', r.status, t('st_' + r.status));
      b.append(dip(num, LRP.FAM[S.board.fam].dip));
      if (!r.data && r.set) c.append(el('small', '', t('setname', ROMSETS(r))));
      if (r.status !== 'none') detail(r).forEach(x => d.append(el('small', '', x)));
      tr.append(a, b, c, d); return tr;
    }));
    // 4
    $('go').disabled = !!S.busy || !S.board || !ready;
    $('log').disabled = !!S.busy || !S.board || !ar.length;
    $('outMsg').replaceChildren(...(S.busy ? [line('muted', t('working'))] : S.out && S.out.err ? [line('bad', err(S.out.err))] : S.out ? [line('ok', t('done', S.out.name, S.out.count))] : []));
    $('how').innerHTML = S.board ? howto(S.board) : '';   // feste Texte, keine Nutzerdaten
  }

  // --- Eingaben ---
  $('board').onchange = e => {
    S.model = e.target.value;
    const v = variants().filter(b => b.kind !== 'sd'), id = v.length === 1 ? v[0].id : '';
    render(); $('variant').value = id; pickBoard(id);      // nur eine Variante: gleich waehlen
  };
  $('variant').onchange = e => pickBoard(e.target.value);
  $('all').onchange = render;
  document.querySelectorAll('[data-lang]').forEach(x => { x.onclick = () => { S.lang = x.dataset.lang; store.set(S.lang); render(); }; });
  for (const [btn, inp, fn] of [['pickJic', 'fileJic', f => ownJic(f[0])], ['pickRom', 'fileRom', addRoms], ['pickDir', 'dirRom', addRoms]]) {
    $(btn).onclick = () => $(inp).click();
    $(inp).onchange = e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) fn(f); };
  }
  async function walk(entry) {
    if (entry.isFile) return [await new Promise((ok, no) => entry.file(ok, no))];
    const rd = entry.createReader(), out = [];
    for (;;) { const l = await new Promise((ok, no) => rd.readEntries(ok, no)); if (!l.length) return out; for (const x of l) out.push(...await walk(x)); }
  }
  // versehentlich daneben fallen lassen darf die Seite nicht verlassen
  for (const n of ['dragover', 'drop']) window.addEventListener(n, e => e.preventDefault());
  for (const [id, fn] of [['dropJic', f => ownJic(f[0])], ['dropRom', f => { const j = f.filter(x => /\.jic$/i.test(x.name)); if (j.length) ownJic(j[0]); return addRoms(f.filter(x => !/\.jic$/i.test(x.name))); }]]) {
    const z = $(id);
    z.ondragover = () => z.classList.add('over'); z.ondragleave = () => z.classList.remove('over');
    z.ondrop = async e => {
      z.classList.remove('over');
      const plain = [...e.dataTransfer.files], ent = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry());
      let f = plain;
      if (ent.length && ent.every(Boolean)) try { f = (await Promise.all(ent.map(walk))).flat(); } catch (x) { f = plain; }
      if (f.length) fn(f);
    };
  }
  render();
})();
