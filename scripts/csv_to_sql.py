"""問題CSV → データベースに直接流し込むSQL（Cloudflare D1のコンソールや、操作ツール用）。
  python3 scripts/csv_to_sql.py 問題.csv 出力フォルダ
出力: 00_migrate.sql（旧い形式のデータベース専用。すでに新しい形式なら、実行しない）／10_questions_NN.sql（問題の登録）／90_counts.sql（件数の更新）
通常は、管理画面の「問題データ」からCSVを取り込むほうが簡単で、安全です。"""
import csv, os, re, sys
src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
for f in os.listdir(out):
    if f.endswith(".sql"): os.remove(os.path.join(out, f))
rows = list(csv.DictReader(open(src, encoding="utf-8-sig")))
def code(name):
    m = re.fullmatch(r"(\d+)級", name)
    if m: return f"k{int(m.group(1))}"
    if name == "初段": return "d1"
    return f"d{int(re.fullmatch(r'(\d+)段', name).group(1))}"
q = lambda s: "'" + s.replace("'", "''") + "'"
MIG = """DROP TABLE IF EXISTS questions;
CREATE TABLE questions(
    id INTEGER PRIMARY KEY, level_id INTEGER NOT NULL REFERENCES levels(id),
    direction TEXT NOT NULL CHECK(direction IN ('en2ja','ja2en')),
    seq INTEGER NOT NULL CHECK(seq BETWEEN 1 AND 999), en_text TEXT NOT NULL, ja_text TEXT NOT NULL,
    target_en TEXT NOT NULL, target_ja TEXT NOT NULL, grammar_note TEXT NOT NULL DEFAULT '',
    UNIQUE(level_id, direction, seq));
ALTER TABLE levels ADD COLUMN total_en2ja INTEGER NOT NULL DEFAULT 0;
ALTER TABLE levels ADD COLUMN max_en2ja INTEGER NOT NULL DEFAULT 0;
ALTER TABLE levels ADD COLUMN total_ja2en INTEGER NOT NULL DEFAULT 0;
ALTER TABLE levels ADD COLUMN max_ja2en INTEGER NOT NULL DEFAULT 0;
"""
open(os.path.join(out, "00_migrate.sql"), "w", encoding="utf-8").write(MIG)
HEAD = "INSERT INTO questions(level_id,direction,seq,en_text,ja_text,target_en,target_ja,grammar_note) VALUES\n"
chunks, cur, size = [], [], 0
for r in rows:
    d = "en2ja" if r["方向"] == "英日" else "ja2en"
    v = f"((SELECT id FROM levels WHERE code='{code(r['級・段'])}'),'{d}',{int(r['番号'])},{q(r['英文'])},{q(r['和文'])},{q(r['英単語'])},{q(r['日本語の単語'])},{q(r.get('文法メモ') or '')})"
    if size + len(v.encode()) > 60000: chunks.append(cur); cur, size = [], 0
    cur.append(v); size += len(v.encode()) + 2
chunks.append(cur)
for i, c in enumerate(chunks, 1):
    open(os.path.join(out, f"10_questions_{i:02d}.sql"), "w", encoding="utf-8").write(HEAD + ",\n".join(c) + ";\n")
open(os.path.join(out, "90_counts.sql"), "w", encoding="utf-8").write("""UPDATE levels SET
 total_en2ja=(SELECT COUNT(*) FROM questions WHERE level_id=levels.id AND direction='en2ja'), max_en2ja=COALESCE((SELECT MAX(seq) FROM questions WHERE level_id=levels.id AND direction='en2ja'),0),
 total_ja2en=(SELECT COUNT(*) FROM questions WHERE level_id=levels.id AND direction='ja2en'), max_ja2en=COALESCE((SELECT MAX(seq) FROM questions WHERE level_id=levels.id AND direction='ja2en'),0);
""")
print(len(rows), "行 →", len(chunks), "個の登録SQL")
