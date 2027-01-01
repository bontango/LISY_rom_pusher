"""Neue GottFA-/Gosof-Releases in den LISY ROM Pusher uebernehmen und den Upload-Ordner bauen.

    python tools/release.py [--dry]

Ablauf: neueste .jic je Board suchen -> boards.json -> gen_data.py -> alle Tests ->
upload/rompusher. Bei einem Fehler wird der alte Stand wiederhergestellt. Es wird nichts
committet oder gepusht und in den Nachbarprojekten nur gelesen.
"""
import argparse, datetime, hashlib, json, os, re, shutil, subprocess, sys, tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DOCS, UPLOAD = os.path.join(ROOT, 'docs'), os.path.join(ROOT, 'upload', 'rompusher')
BOARDS = os.path.join(HERE, 'boards.json')


def version(name):
    """'GottFA1_PLuS_v530.jic' -> ('GottFA1_PLuS_v', 5, 30);  '..._v10.103.jic' -> (..., 10, 103)"""
    m = re.fullmatch(r'(.*_v)(?:(\d+)\.(\d+)|(\d)(\d\d))\.jic', name)
    return m and (m[1], int(m[2] or m[4]), int(m[3] or m[5]))


def newest(folder, name):
    v = version(name)
    if not v: raise SystemExit('Version nicht lesbar: ' + name)
    same = [(w[2], f) for f in os.listdir(folder) if (w := version(f)) and w[:2] == v[:2]]
    if not same: raise SystemExit('Kein Release gefunden: ' + os.path.join(folder, name))
    top = max(same)
    return top[1] if top[0] > v[2] else name


def dump(d):
    rows = lambda k: ',\n'.join(json.dumps(b, ensure_ascii=False) for b in d[k])
    return '{\n"stand": "%s",\n"angeboten": [\n%s\n],\n"frueher": [\n%s\n]\n}\n' % (d['stand'], rows('angeboten'), rows('frueher'))


def run_all(jobs):
    """Prozesse gleichzeitig starten; Ausgabe nur von fehlgeschlagenen"""
    ps = []
    for name, cmd, env in jobs:
        log = tempfile.TemporaryFile('w+', encoding='utf-8', errors='replace')
        ps.append((name, subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT, cwd=ROOT, env={**os.environ, **env}), log))
    bad = []
    for name, p, log in ps:
        try: code = p.wait(timeout=300)
        except subprocess.TimeoutExpired: p.kill(); code = 'Zeit abgelaufen'
        log.seek(0); text = log.read(); log.close()
        print('  %-28s %s' % (name, 'ok' if code == 0 else 'FEHLER (%s)' % code))
        if code != 0: bad.append(name); print('    ' + text.replace('\n', '\n    '))
    if bad: raise RuntimeError('fehlgeschlagen: ' + ', '.join(bad))


def build_upload(dst):
    shutil.copytree(DOCS, dst, ignore=shutil.ignore_patterns('Thumbs.db'))
    p = os.path.join(dst, 'index.html')
    with open(p, encoding='utf-8') as f: t = f.read()
    # Pruefsumme anhaengen, damit Browser nach dem Hochladen keine alten Dateien mischen
    def stamp(m):
        with open(os.path.join(dst, m[2]), 'rb') as f: return '%s="%s?v=%s"' % (m[1], m[2], hashlib.sha256(f.read()).hexdigest()[:8])
    t = re.sub(r'(src|href)="((?:js|data|css)/[^"?]+)"', stamp, t)
    with open(p, 'w', encoding='utf-8', newline='\n') as f: f.write(t)


def main():
    ap = argparse.ArgumentParser(description='Neue Releases uebernehmen, testen, Upload-Ordner bauen')
    ap.add_argument('--dry', action='store_true', help='nur zeigen, was neu ist')
    a = ap.parse_args()
    import gen_data as g
    folder = lambda b: os.path.join(g.BINDIR.get(b['fam'], g.BING), os.path.dirname(b['file']))
    with open(BOARDS, encoding='utf-8') as f: before = f.read()
    d = json.loads(before)

    print('Releases:')
    changed, noref = [], []
    for b in d['angeboten']:
        old = os.path.basename(b['file']); new = newest(folder(b), old)
        ref = os.path.exists(os.path.join(folder(b), new.replace('.jic', '_roms.jic')))
        print('  %s %-50s %s' % ('NEU' if new != old else '   ', b['board'] + ' ' + b['variant'].split(' … ')[0], new if new == old else old + ' -> ' + new))
        if not ref: noref.append(new)
        if new != old:
            prev = dict(b, id=re.sub(r'\W', '_', old[:-4]).lower())
            if all(x['file'] != b['file'] for x in d['frueher']): d['frueher'].append(prev)
            b['file'] = os.path.dirname(b['file']) + '/' + new
            d['frueher'] = [x for x in d['frueher'] if x['file'] != b['file']]
            changed.append(new)
    if noref: print('Ohne _roms.jic, also ohne Bytevergleich mit einer Quartus-Datei:\n  ' + '\n  '.join(noref))

    # neue Dateien, die zu keinem Eintrag gehoeren (z.B. neue Platine)
    known = {os.path.normcase(os.path.normpath(os.path.join(folder(b), os.path.basename(b['file'])))) for k in ('angeboten', 'frueher') for b in d[k]}
    loose = []
    for root in (g.BIN1, g.BIN80, g.BING):
        for p, _, fs in os.walk(root):
            for f in fs:
                full = os.path.join(p, f)
                if f.endswith('.jic') and not f.endswith('_roms.jic') and os.path.normcase(os.path.normpath(full)) not in known \
                        and datetime.date.fromtimestamp(os.path.getmtime(full)).isoformat() >= d['stand']: loose.append(full)
    if loose: print('Neu seit %s, aber ohne Eintrag in boards.json:\n  %s' % (d['stand'], '\n  '.join(loose)))
    if a.dry: print('%d neue Releases. --dry: nichts geaendert.' % len(changed)); return

    d['stand'] = datetime.date.today().isoformat()
    tmp = tempfile.mkdtemp(prefix='lrp-rel-')
    stage = os.path.join(tmp, 'rompusher')
    for x in ('data', 'base'): shutil.copytree(os.path.join(DOCS, x), os.path.join(tmp, x))
    try:
        with open(BOARDS, 'w', encoding='utf-8', newline='\n') as f: f.write(dump(d))
        print('Generator und Tests:')
        run_all([('Daten erzeugen', [sys.executable, os.path.join(HERE, 'gen_data.py')], {'PYTHONIOENCODING': 'utf-8'})])
        build_upload(stage)
        br = lambda part, name, env: (name, ['node', 'test/browser.mjs', os.path.join(tmp, name.replace(' ', '_')), part], env)
        run_all([('Kern ' + x, ['node', 'test/test.mjs', x], {}) for x in ('refs', 'zips', 'neg')]
                + [br(x, 'Upload ' + x, {'LRP_DOCS': stage}) for x in ('web', 'datei')]
                + [br(x, 'docs ' + x, {}) for x in ('web', 'datei')])
        # erst jetzt den alten Upload-Ordner ersetzen
        if os.path.isdir(UPLOAD): shutil.rmtree(UPLOAD)
        shutil.copytree(stage, UPLOAD)
    except BaseException as e:
        with open(BOARDS, 'w', encoding='utf-8', newline='\n') as f: f.write(before)
        for x in ('data', 'base'): shutil.copytree(os.path.join(tmp, x), os.path.join(DOCS, x), dirs_exist_ok=True)
        print('\nABGEBROCHEN: %s\ndocs/data, docs/base und boards.json sind wieder auf dem alten Stand.' % (e or type(e).__name__))
        sys.exit(1)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)       # enthaelt Testausgaben mit ROMs
    n = sum(len(f) for _, _, f in os.walk(UPLOAD))
    print('\nFertig: %d neue Releases. Veroeffentlichen: Aenderungen committen und pushen, GitHub Pages liefert docs/ aus.' % len(changed))
    print('Kopie fuer einen anderen Webserver (nicht noetig): %s (%d Dateien)' % (UPLOAD, n))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    main()
