"""Lists the phrases the code translates, and which are missing from tools/i18n/*.tsv.

Finds literal keys in js/**/*.js:  t('…'), t("…"), tn('one', 'other', …)
plus the data-driven labels listed in tools/i18n/data_keys.txt (labels the app
translates with t(variable), e.g. surface names or weather descriptions).
  python3 tools/i18n/extract.py            → summary + missing keys
  python3 tools/i18n/extract.py --tsv      → missing keys as TSV rows to fill in
"""
import csv, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
STR = r"""'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\$]|\\.)*)`"""
T_CALL = re.compile(r'(?<![\w.])t\(\s*(?:' + STR + r')')
TN_CALL = re.compile(r'(?<![\w.])tn\(\s*(?:' + STR + r')\s*,\s*(?:' + STR + r')')

def unescape(s):
    return re.sub(r"\\(.)", r"\1", s)

def code_keys():
    keys = []
    for f in sorted((ROOT / 'js').rglob('*.js')):
        if f.parent.name == 'i18n' or f.name == 'i18n.js':
            continue
        src = f.read_text(encoding='utf-8')
        for m in T_CALL.finditer(src):
            k = unescape(next(g for g in m.groups() if g is not None))
            keys.append(k)
        for m in TN_CALL.finditer(src):
            g = [x for x in m.groups() if x is not None]
            keys.append(unescape(g[1]))  # plural entries are keyed by the English "other" form
    data = ROOT / 'tools' / 'i18n' / 'data_keys.txt'
    if data.exists():
        keys += [l.rstrip('\n') for l in data.read_text(encoding='utf-8').splitlines() if l.strip() and not l.startswith('#')]
    seen, out = set(), []
    for k in keys:
        if k.endswith('|'):  # a context prefix joined with a value, e.g. t('uv|' + level)
            continue
        if k not in seen:
            seen.add(k); out.append(k)
    return out

def translated():
    have = set()
    for tsv in (ROOT / 'tools' / 'i18n').glob('*.tsv'):
        with open(tsv, encoding='utf-8', newline='') as f:
            for row in list(csv.reader(f, delimiter='\t', quoting=csv.QUOTE_NONE))[1:]:
                if row and row[0]:
                    have.add(row[0])
    return have

if __name__ == '__main__':
    keys, have = code_keys(), translated()
    missing = [k for k in keys if k not in have]
    if '--tsv' in sys.argv:
        for k in missing:
            print(k + '\t\t\t')
    else:
        print(f'{len(keys)} phrases in code, {len(keys) - len(missing)} translated, {len(missing)} missing')
        for k in missing:
            print('  ' + k)
