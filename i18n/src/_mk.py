# 言語の表：日本語の順（order.json）に並べた訳から、表を作る。並びの数が合わなければ止める
import json, os
ORDER = json.load(open(os.path.join(os.path.dirname(__file__), "order.json")))
PAT = [r"(\d+)分で区切りました。✓ 送ってから、つづきを ● で録れます", r"(\d+)本にする前のテープへ", r"⚠ (\d+) つの音を取れませんでした",
       r"⚠ 途中で止まりました：置き場に置けませんでした（(.+)）。もう一度押すと続きから入れます", r"あなたが録ったテープ（(\d+)）", r"この人が録ったテープ（(\d+)）",
       r"試しを入れています (\d+) / (\d+)", r"送っています (\d+)", r"音のファイルを作っています… (\d+) / (\d+)", r"(.+)のプロフィール"]
def build(lines, pats):
    assert len(lines) == len(ORDER), (len(lines), len(ORDER)); assert len(pats) == len(PAT)
    return dict(zip(ORDER, lines)), [[a, b] for a, b in zip(PAT, pats)]
