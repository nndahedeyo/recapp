#!/bin/sh
# 運用版（index.html）を、テスト版と同じ試験で確かめる（目印だけ recapp にした写しで）
cd "$(dirname "$0")/.." && python3 tools/build_live.py && sed 's/recapp-test/recapp/g' tests/recapp.e2e.js > tests/.live.e2e.tmp.js && APP=live node tests/.live.e2e.tmp.js; r=$?; rm -f tests/.live.e2e.tmp.js; exit $r
