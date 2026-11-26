"""One-off helper used to translate the forked MaskCanvas UI strings from Chinese to English."""
import json, glob, re, sys
keys = json.load(open(sys.argv[1]))
tr = {}
for f in sorted(glob.glob('scripts/i18n/tr*.txt')):
    for line in open(f, encoding='utf8'):
        line = line.rstrip('\n')
        if not line: continue
        i, t = line.split('\t', 1)
        tr[keys[int(i)]] = t
missing = [k for k in keys if k not in tr]
print('translations', len(tr), 'missing', len(missing))
files = [f for f in glob.glob('app/*.ts') + glob.glob('app/*.tsx') + ['app/index.html']]
order = sorted(tr, key=len, reverse=True)
for f in files:
    s = open(f, encoding='utf8').read(); o = s
    for k in order:
        if k in s: s = s.replace(k, tr[k])
    if s != o: open(f, 'w', encoding='utf8').write(s); print('updated', f)
