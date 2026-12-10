// 問題CSVを取り込んだうえで、全問題について「出題→空欄補充」が正しく作れるか、全級・段の通し練習が動くかを確認する。
//   node scripts/check-real-data.mjs 問題.csv
import { readFileSync } from "node:fs";
import { D1Shim } from "../test/d1shim.mjs";
import { ensureSchema } from "../src/schema.js";
import { importCsv } from "../src/importer.js";
import { BLANK, blankSentence, expectedWord, expectedSentence, sourceSentence } from "../src/engine.js";
import { MockClient } from "../src/ai.js";
import { Client } from "../test/helpers.mjs";
import worker from "../src/index.js";

const lines = readFileSync(process.argv[2], "utf8").replace(/^\ufeff/, "").split(/\r?\n/).filter((l) => l.trim());
const db = new D1Shim();
await ensureSchema(db);
for (let i = 1; i < lines.length; i += 200) {
  const r = await importCsv(db, [lines[0], ...lines.slice(i, i + 200)].join("\n"), { rowOffset: i - 1 });
  if (!r.ok) { console.log("取り込みエラー", r.errors.slice(0, 5)); process.exit(1); }
}
const all = (await db.prepare("SELECT q.*, l.name AS level, l.code FROM questions q JOIN levels l ON l.id=q.level_id ORDER BY l.order_no, q.direction, q.seq").all()).results;
const problems = [];
for (const q of all) {
  for (const d of ["en2ja", "ja2en"]) {
    if (q.direction !== d) continue;
    const b = blankSentence(q, d), w = expectedWord(q, d), src = sourceSentence(q, d), exp = expectedSentence(q, d);
    if (!b.includes(BLANK)) problems.push(`${q.level} ${d} ${q.seq}: 空欄が作れない（${exp} / ${w}）`);
    else if (b === exp) problems.push(`${q.level} ${d} ${q.seq}: 空欄にしても文が変わらない`);
    if (!w || !src || !exp) problems.push(`${q.level} ${d} ${q.seq}: 空の項目がある`);
    if (b.split(BLANK).length - 1 !== 1) problems.push(`${q.level} ${d} ${q.seq}: 空欄が複数（${b}）`);
  }
}
console.log(`全${all.length}問の空欄生成チェック: 問題 ${problems.length} 件`);
problems.slice(0, 20).forEach((p) => console.log("  " + p));

// 通し練習: 全ての級・段×向きの先頭と末尾のセットを、実際のアプリのAPIで、全問正解で解く（AIはモック）
const env = { DB: db, ASSETS: { fetch: async () => new Response("") }, AI_MODE: "mock", COOKIE_SECURE: "0", PBKDF2_ITERS: "2000", SETUP_TOKEN: "t".repeat(24), __aiClient: new MockClient() };
const admin = new Client(env);
await admin.post("/api/setup", { setup_token: "t".repeat(24), password: "adminpass1" });
await admin.login("admin", "adminpass1");
await admin.post("/api/admin/users", { users: [{ login_id: "kid", password: "pass1234" }] });
const kid = new Client(env); await kid.login("kid", "pass1234");
const lv = (await kid.get("/api/levels")).data.levels;
let rounds = 0, fails = [];
for (const l of lv) for (const d of ["en2ja", "ja2en"]) {
  const max = l.max_seq[d]; if (!max) continue;
  for (const start of [1, Math.max(1, max - 4)]) {
    const r = await kid.post("/api/rounds", { level_code: l.code, direction: d, start_seq: start });
    if (r.status !== 200) { fails.push(`${l.name} ${d} ${start}: 開始できない ${JSON.stringify(r.data)}`); continue; }
    const v = (await kid.get(`/api/rounds/${r.data.round_id}`)).data;
    const rows = (await db.prepare("SELECT rq.id rq_id, q.* FROM round_questions rq JOIN questions q ON q.id=rq.question_id WHERE rq.round_id=?").bind(v.id).all()).results;
    const key = d === "en2ja" ? "ja_text" : "en_text";
    const answers = Object.fromEntries(rows.map((x) => [String(x.rq_id), x[key]]));
    const s = await kid.post(`/api/rounds/${v.id}/answers`, { answers });
    if (s.status !== 200 || s.data.view.stage !== "done") fails.push(`${l.name} ${d} ${start}: 全問正解で完了しない ${JSON.stringify(s.data).slice(0, 120)}`);
    rounds++;
  }
}
console.log(`通し練習: ${rounds}セットを実行、失敗 ${fails.length} 件`);
fails.slice(0, 10).forEach((f) => console.log("  " + f));
process.exit(problems.length || fails.length ? 1 : 0);
