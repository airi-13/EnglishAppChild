// 問題CSVを、アプリと同じ検証にかけて、取り込める状態か確認する（データベースには何も書き込まない）。
//   node scripts/validate-csv.mjs 問題.csv
import { readFileSync } from "node:fs";
import { D1Shim } from "../test/d1shim.mjs";
import { ensureSchema } from "../src/schema.js";
import { importCsv } from "../src/importer.js";

const file = process.argv[2];
if (!file) { console.log("使い方: node scripts/validate-csv.mjs 問題.csv"); process.exit(1); }
const lines = readFileSync(file, "utf8").replace(/^\ufeff/, "").split(/\r?\n/).filter((l) => l.trim());
const head = lines[0];
const db = new D1Shim();
await ensureSchema(db);
let total = 0;
const errors = [], seen = new Set();
for (let i = 1; i < lines.length; i += 200) {
  const r = await importCsv(db, [head, ...lines.slice(i, i + 200)].join("\n"), { dryRun: false, rowOffset: i - 1 });
  if (!r.ok) errors.push(...r.errors);
  else { total += r.imported; for (const k of r.keys) { if (seen.has(k)) errors.push({ row: 0, message: `重複: ${k}` }); seen.add(k); } }
}
console.log(`検証した行: ${lines.length - 1} ／ 取り込める行: ${total} ／ エラー: ${errors.length}`);
for (const e of errors.slice(0, 30)) console.log(`  行${e.row}: ${e.message}`);
const rows = (await db.prepare("SELECT name, total_en2ja, total_ja2en FROM levels ORDER BY order_no").all()).results.filter((l) => l.total_en2ja || l.total_ja2en);
console.log("級・段ごとの件数（英日/日英）:", rows.map((l) => `${l.name}:${l.total_en2ja}/${l.total_ja2en}`).join("  "));
process.exit(errors.length ? 1 : 0);
