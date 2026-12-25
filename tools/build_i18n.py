# 言葉の表（i18n/src/<言語>.py）から、アプリが読む i18n/<言語>.js を作る。日本語の表（i18n_keys.json）とずれていたら止める
import json, sys, os, importlib.util, re
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
keys = json.load(open(os.path.join(root, "i18n_keys.json")))
srcd = os.path.join(root, "i18n", "src"); bad = 0
for f in sorted(os.listdir(srcd)):
    if not f.endswith(".py") or f.startswith("_"): continue
    lang = f[:-3]; spec = importlib.util.spec_from_file_location(lang, os.path.join(srcd, f)); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    miss = [k for k in keys if k not in m.T]; extra = [k for k in m.T if k not in keys]
    holes = [k for k in keys if k in m.T and sorted(re.findall(r"\{\d\}", k)) != sorted(re.findall(r"\{\d\}", m.T[k]))]   # {0} などの数が合うか
    tags = [k for k in keys if k in m.T and len(re.findall(r"<b>", k)) != len(re.findall(r"<b>", m.T[k]))]
    if miss or extra or holes: bad = 1; print(lang, "表がずれています", "足りない", len(miss), miss[:3], "余分", extra[:3], "{n} が合わない", holes[:3])
    if tags: print(lang, "（注意）太字の数が日本語と違う:", len(tags))
    js = "window.I18N=" + json.dumps({"title": m.TITLE, "d": m.T, "p": m.P}, ensure_ascii=False, separators=(",", ":")) + ";\n"
    open(os.path.join(root, "i18n", lang + ".js"), "w").write(js); print(lang, len(m.T), "件", len(js.encode()), "バイト")
sys.exit(bad)
