# テスト版（test/index.html）から運用版（index.html）を作る。違いは：目印（NS）・試しのテープをなくす・題名・置き場所
import re, shutil, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
s = (root / "test/index.html").read_text()
def rep(a, b, n=1):
    global s
    assert s.count(a) == n, (a[:60], s.count(a)); s = s.replace(a, b)
rep('<title>Tape chat（テスト版）</title>', '<title>Tape chat</title>')
rep(' <span class="tb">テスト版</span></h1>', '</h1>')
s, k = re.subn(r'\n  <p class="seed">テスト版だけ：.*?</p>', '', s, count=1, flags=re.S); assert k == 1
rep('<script src="../sig.js"></script>', '<script src="sig.js"></script>')
rep('const MB_URL = "../vendor/mediabunny.min.mjs";', 'const MB_URL = "vendor/mediabunny.min.mjs";')
rep('const I18N_DIR = "../i18n/"', 'const I18N_DIR = "i18n/"')
rep('const NS = "recapp-test";                        // テスト版の目印（本番と混ざらない）', 'const NS = "recapp";                             // 運用版の目印（テスト版と混ざらない）')
i = s.index('// ---------- テスト版だけ：試しのテープ ----------'); j = s.index('// ---------- 操作 ----------')
s = s[:i] + s[j:]
rep('  else if (a === "seed") seedDemo();\n  else if (a === "reset") resetTest(b);\n', '')
assert "recapp-test" not in s and "seedDemo" not in s and "resetTest" not in s
(root / "index.html").write_text(s)
for f in ("rec.worklet.js", "verify.js", "icon.svg", "icon-180.png", "sw.js"): shutil.copy(root / "test" / f, root / f)
print("index.html を作りました")
