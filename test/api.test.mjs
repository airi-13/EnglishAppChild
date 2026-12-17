import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Client, SAMPLE_CSV, exactAnswers, makeEnv, seeded, startRound, truth } from "./helpers.mjs";
import { parseCsv, importCsv } from "../src/importer.js";
import { hashPassword, verifyPassword } from "../src/auth.js";

const submit = (c, v, a) => c.post(`/api/rounds/${v.id}/answers`, { answers: a });

describe("初期設定とログイン", () => {
  test("初期設定: トークン・パスワード・二重作成の検証", async () => {
    const env = makeEnv();
    const c = new Client(env);
    assert.deepEqual((await c.get("/api/status")).data, { needs_setup: true });
    assert.equal((await c.post("/api/setup", { setup_token: "bad", password: "adminpass1" })).status, 403);
    assert.equal((await c.post("/api/setup", { setup_token: "setup-token-for-tests", password: "short" })).status, 400);
    assert.equal((await c.post("/api/setup", { setup_token: "setup-token-for-tests", password: "adminpass1" })).status, 200);
    assert.deepEqual((await c.get("/api/status")).data, { needs_setup: false });
    assert.equal((await c.post("/api/setup", { setup_token: "setup-token-for-tests", password: "another-pass" })).status, 409);
    assert.equal((await c.login("admin", "adminpass1")).status, 200);
  });
  test("初期設定: SETUP_TOKEN 未設定なら使えない／間違いが続くとロック", async () => {
    const env = makeEnv({ SETUP_TOKEN: "" });
    assert.equal((await new Client(env).post("/api/setup", { setup_token: "", password: "adminpass1" })).status, 403);
    const env2 = makeEnv();
    const c = new Client(env2);
    for (let i = 0; i < 5; i++) await c.post("/api/setup", { setup_token: "x" + i, password: "adminpass1" });
    assert.equal((await c.post("/api/setup", { setup_token: "setup-token-for-tests", password: "adminpass1" })).status, 429);
  });
  test("誤パスワード・5回失敗でロック・成功で記録が消える", async () => {
    const { env } = await seeded();
    const c = new Client(env);
    assert.equal((await c.login("stu1", "bad")).status, 401);
    assert.equal((await c.login("stu1", "pass1234")).status, 200);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM login_attempts WHERE login_id='stu1'").first()).n, 0);
    for (let i = 0; i < 5; i++) await c.login("stu1", "bad");
    assert.equal((await c.login("stu1", "pass1234")).status, 429);
  });
  test("権限・CSRF対策", async () => {
    const { env, s1, admin } = await seeded();
    assert.equal((await new Client(env).get("/api/levels")).status, 401);
    assert.equal((await s1.get("/api/admin/overview")).status, 403);
    assert.equal((await s1.post("/api/admin/users", { users: [{ login_id: "x12" }] })).status, 403);
    assert.equal((await admin.get("/api/admin/overview")).status, 200);
    assert.equal((await s1.req("POST", "/api/rounds", "level_code=k20", { "Content-Type": "application/x-www-form-urlencoded" })).status, 415);
    assert.equal((await s1.post("/api/rounds", { level_code: "k20", direction: "en2ja", start_seq: 1 }, { Origin: "http://evil.example" })).status, 403);
    assert.equal((await s1.post("/api/rounds", { level_code: "k20", direction: "en2ja", start_seq: 1 }, { Origin: "http://example.test" })).status, 200);
  });
  test("パスワード再発行で既存のログインが無効／停止した生徒はログインできない", async () => {
    const { env, admin, s1 } = await seeded();
    const uid = (await env.DB.prepare("SELECT id FROM users WHERE login_id='stu1'").first()).id;
    assert.equal((await s1.get("/api/me")).status, 200);
    assert.equal((await admin.post(`/api/admin/users/${uid}/reset_password`, { password: "newpass99" })).status, 200);
    assert.equal((await s1.get("/api/me")).status, 401);
    assert.equal((await new Client(env).login("stu1", "pass1234")).status, 401);
    const c = new Client(env);
    assert.equal((await c.login("stu1", "newpass99")).status, 200);
    await admin.post(`/api/admin/users/${uid}/active`, { active: false });
    assert.equal((await c.get("/api/me")).status, 401);
    assert.equal((await new Client(env).login("stu1", "newpass99")).status, 401);
  });
  test("パスワードの保存形式・ID検証・重複・人数上限", async () => {
    const { env, admin } = await seeded();
    const row = await env.DB.prepare("SELECT password_hash FROM users WHERE login_id='stu1'").first();
    assert.match(row.password_hash, /^pbkdf2\$2000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    assert.ok(!row.password_hash.includes("pass1234"));
    const r = await admin.post("/api/admin/users", { users: [{ login_id: "STU1" }, { login_id: "ok_user" }, { login_id: "x" }] });
    assert.equal(r.data.created.length, 1);
    assert.equal(r.data.errors.length, 2);
    assert.equal(r.data.created[0].password.length, 8);
    const many = Array.from({ length: 21 }, (_, i) => ({ login_id: "bulk" + i }));
    assert.equal((await admin.post("/api/admin/users", { users: many })).status, 400);
  });
  test("パスワード: 改ざん・形式不正・上限超えを拒否", async () => {
    const h = await hashPassword("secret-pass", 3000);
    assert.ok(await verifyPassword("secret-pass", h));
    assert.ok(!(await verifyPassword("wrong", h)));
    for (const bad of ["", "pbkdf2$", "pbkdf2$99999999$00$00", "pbkdf2$0$00$00", "garbage", "pbkdf2$3000$zz$00", "scrypt$00$00"]) assert.ok(!(await verifyPassword("x", bad)), bad);
    assert.match(await hashPassword("x", 999999), /^pbkdf2\$100000\$/); // Workersの上限に丸める
  });
});

describe("出題フロー", () => {
  test("本文の段階では正解が送られない", async () => {
    const { env, s1 } = await seeded();
    const v = await startRound(s1);
    assert.equal(v.stage, "answer");
    assert.equal(v.items.length, 5);
    const blob = JSON.stringify(v);
    for (const q of (await truth(env, v.id)).values()) assert.ok(!blob.includes(q.ja_text));
    assert.ok(!blob.includes("expected"));
  });
  test("全問正解: AIを使わず、進捗が保存され、続きの5問へ", async () => {
    const { env, s1, mock } = await seeded();
    const v = await startRound(s1);
    const r = await submit(s1, v, await exactAnswers(env, v));
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.view.stage, "done");
    assert.equal(r.data.view.summary.perfect, true);
    assert.deepEqual(r.data.view.next, { level_code: "k20", level_name: "20級", start_seq: 6 });
    assert.deepEqual(mock.calls, []);
    const lv = Object.fromEntries((await s1.get("/api/levels")).data.levels.map((l) => [l.code, l]));
    assert.equal(lv.k20.next.en2ja, 6);
    assert.equal(lv.k20.next.ja2en, 1);
    const v2 = await startRound(s1, "k20", "en2ja", 6);
    assert.deepEqual(v2.items.map((i) => i.no), [6, 7, 8, 9, 10]);
  });
  test("未回答・空白・文字数超過は拒否される", async () => {
    const { env, s1 } = await seeded();
    const v = await startRound(s1);
    const ans = await exactAnswers(env, v);
    const k = Object.keys(ans)[2];
    ans[k] = "   ";
    let r = await submit(s1, v, ans);
    assert.equal(r.status, 400);
    assert.deepEqual(r.data.missing, [3]);
    delete ans[k];
    assert.equal((await submit(s1, v, ans)).status, 400);
    assert.equal((await submit(s1, v, Object.fromEntries(v.items.map((i) => [String(i.rq_id), "あ".repeat(201)])))).status, 400);
    assert.equal((await s1.get(`/api/rounds/${v.id}`)).data.stage, "answer");
  });
  test("間違い → 空欄補充（正解）→ 完了", async () => {
    const { env, s1 } = await seeded();
    const v = await startRound(s1);
    const ans = await exactAnswers(env, v);
    const wrong = Object.keys(ans).slice(0, 2);
    wrong.forEach((k) => (ans[k] = "ぜんぜん違う答え"));
    const r = await submit(s1, v, ans);
    const v2 = r.data.view;
    assert.equal(v2.stage, "fillin");
    assert.deepEqual(new Set(v2.items.map((i) => String(i.rq_id))), new Set(wrong));
    v2.items.forEach((i) => assert.ok(i.blank.includes("＿＿＿")));
    const t = await truth(env, v.id);
    const r2 = await submit(s1, v2, Object.fromEntries(v2.items.map((i) => [String(i.rq_id), t.get(i.rq_id).target_ja])));
    assert.equal(r2.data.view.stage, "done");
    assert.equal(r2.data.view.summary.words.length, 2);
    assert.ok(r2.data.view.items.filter((i) => i.s1_ok === 0).every((i) => i.s2_feedback));
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM attempts WHERE stage=1").first()).n, 5);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM attempts WHERE stage=2 AND is_correct=1").first()).n, 2);
  });
  test("日英: 空欄でも間違い → 解説＋確認テスト → 完了。大文字小文字・ピリオドは無視", async () => {
    const { env, s1 } = await seeded();
    const v = await startRound(s1, "k20", "ja2en", 1);
    const ans = await exactAnswers(env, v);
    ans[Object.keys(ans)[0]] = "completely wrong";
    const v2 = (await submit(s1, v, ans)).data.view;
    assert.equal(v2.stage, "fillin");
    const v3 = (await submit(s1, v2, { [String(v2.items[0].rq_id)]: "bad" })).data.view;
    assert.equal(v3.stage, "review");
    assert.equal(v3.items.length, 1);
    assert.ok(v3.items[0].explanation && v3.items[0].test_prompt);
    const v4 = (await submit(s1, v3, { [String(v3.items[0].rq_id)]: "My test answer" })).data.view;
    assert.equal(v4.stage, "done");
    assert.equal(v4.summary.words.length, 1);
    const stages = (await env.DB.prepare("SELECT DISTINCT stage FROM attempts ORDER BY stage").all()).results.map((r) => r.stage);
    assert.deepEqual(stages, [1, 2, 3]);
    const v5 = await startRound(s1, "k20", "ja2en", 6);
    const a5 = Object.fromEntries(Object.entries(await exactAnswers(env, v5)).map(([k, x]) => [k, x.toUpperCase().replace(/\.$/, "")]));
    assert.equal((await submit(s1, v5, a5)).data.view.summary.perfect, true);
  });
  test("AIが言い換えを正解と判定する", async () => {
    const { env, s1 } = await seeded();
    const v = await startRound(s1);
    const ans = await exactAnswers(env, v);
    const k = Object.keys(ans)[0];
    ans[k] += " #ok";
    assert.equal((await submit(s1, v, ans)).data.view.summary.perfect, true);
    assert.equal((await env.DB.prepare("SELECT judged_by FROM attempts WHERE answer_text LIKE '%#ok'").first()).judged_by, "ai");
  });
  test("二重送信は409で、記録が重複しない（直列・同時とも）", async () => {
    const { env, s1 } = await seeded();
    const v = await startRound(s1);
    const ans = await exactAnswers(env, v);
    assert.equal((await submit(s1, v, ans)).status, 200);
    assert.equal((await submit(s1, v, ans)).status, 409);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM attempts").first()).n, 5);
    // 同時送信（AIの待ちを挟むと、両方が検証を通過する）
    const v2 = await startRound(s1, "k20", "en2ja", 6);
    const a2 = await exactAnswers(env, v2);
    a2[Object.keys(a2)[0]] = "ちがう答え";
    env.mock.latencyMs = 30;
    const [x, y] = await Promise.all([submit(s1, v2, a2), submit(s1, v2, a2)]);
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM attempts WHERE round_id=?").bind(v2.id).first()).n, 5);
  });
  test("再開・やめる・同時開始でもセットは1つ", async () => {
    const { env, s1 } = await seeded();
    const v = await startRound(s1);
    const r = await s1.post("/api/rounds", { level_code: "k19", direction: "ja2en", start_seq: 3 });
    assert.equal(r.data.resumed, true);
    assert.equal(r.data.round_id, v.id);
    assert.equal((await s1.get("/api/rounds/active")).data.round_id, v.id);
    await s1.post(`/api/rounds/${v.id}/abandon`);
    assert.equal((await s1.get("/api/rounds/active")).data.round_id, null);
    const rs = await Promise.all([1, 2, 3].map(() => s1.post("/api/rounds", { level_code: "k19", direction: "ja2en", start_seq: 3 })));
    assert.equal(new Set(rs.map((x) => x.data.round_id)).size, 1);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM rounds WHERE user_id=(SELECT id FROM users WHERE login_id='stu1') AND stage IN ('answer','fillin','review')").first()).n, 1);
  });
  test("級の最後で次の級へ、最後の段で終了／不正な指定", async () => {
    const { env, s1 } = await seeded();
    const v = await startRound(s1, "k20", "en2ja", 36);
    assert.deepEqual(v.items.map((i) => i.no), [36, 37, 38, 39, 40]);
    assert.deepEqual((await submit(s1, v, await exactAnswers(env, v))).data.view.next, { level_code: "k19", level_name: "19級", start_seq: 1, level_up: true });
    const v2 = await startRound(s1, "d15", "en2ja", 36);
    assert.equal((await submit(s1, v2, await exactAnswers(env, v2))).data.view.next, null);
    const s = new Client(env); await s.login("stu2", "pass5678");
    for (const [body, code] of [[{ level_code: "zzz", direction: "en2ja", start_seq: 1 }, 404], [{ level_code: "k20", direction: "xx", start_seq: 1 }, 400], [{ level_code: "k20", direction: "en2ja", start_seq: "abc" }, 400],
      [{ level_code: "k20", direction: "en2ja", start_seq: 0 }, 400], [{ level_code: "k20", direction: "en2ja", start_seq: 99 }, 404]])
      assert.equal((await s.post("/api/rounds", body)).status, code, JSON.stringify(body));
  });
  test("他の生徒のセットは見られない・送れない", async () => {
    const { env, s1, s2 } = await seeded();
    const v = await startRound(s1);
    assert.equal((await s2.get(`/api/rounds/${v.id}`)).status, 404);
    assert.equal((await submit(s2, v, {})).status, 404);
    assert.equal((await s2.post(`/api/rounds/${v.id}/abandon`)).status, 404);
    const v2 = await startRound(s2);
    assert.equal((await submit(s2, v2, Object.fromEntries(v.items.map((i) => [String(i.rq_id), "x"])))).status, 400);
  });
  test("1回のAPI呼び出しで使うD1クエリは、無料枠の上限(1,000)よりずっと少ない", async () => {
    const { env, s1 } = await seeded();
    let max = 0;
    const orig = s1.req.bind(s1);
    s1.req = async (...a) => { const q0 = env.DB.queries; const r = await orig(...a); max = Math.max(max, env.DB.queries - q0); return r; };
    const v = await startRound(s1);
    const ans = await exactAnswers(env, v);
    ans[Object.keys(ans)[0]] = "x";
    let view = (await submit(s1, v, ans)).data.view;
    view = (await submit(s1, view, { [String(view.items[0].rq_id)]: "bad" })).data.view;
    await submit(s1, view, { [String(view.items[0].rq_id)]: "z" });
    assert.ok(max <= 40, `max queries per request = ${max}`);
  });
});

describe("AIが使えないとき", () => {
  test("全面停止でも最後まで進める／復旧後は通常採点", async () => {
    const { env, s1, admin, mock } = await seeded();
    mock.fail = 100;
    const v = await startRound(s1);
    const ans = await exactAnswers(env, v);
    const k = Object.keys(ans)[0];
    ans[k] += " #ok";
    const r = await submit(s1, v, ans);
    assert.equal(r.status, 200);
    assert.ok(r.data.warnings.length);
    const v2 = r.data.view;
    assert.equal(v2.stage, "fillin");
    const t = await truth(env, v.id);
    const it = v2.items[0];
    const v3 = (await submit(s1, v2, { [String(it.rq_id)]: "bad" })).data.view;
    assert.equal(v3.stage, "review");
    assert.ok(v3.items[0].explanation);
    const v4 = (await submit(s1, v3, { [String(v3.items[0].rq_id)]: t.get(it.rq_id).ja_text })).data.view;
    assert.equal(v4.stage, "done");
    const by = (await env.DB.prepare("SELECT DISTINCT judged_by FROM attempts").all()).results.map((x) => x.judged_by);
    assert.ok(by.includes("fallback"));
    assert.ok((await admin.get("/api/admin/overview")).data.fallback_judgments >= 1);
    mock.fail = 0;
    const w = await startRound(s1, "k20", "en2ja", 6);
    const a = await exactAnswers(env, w);
    a[Object.keys(a)[0]] = "ちがう";
    const r2 = await submit(s1, w, a);
    assert.deepEqual(r2.data.warnings, []);
  });
});

describe("管理者機能", () => {
  test("CSVパーサ（引用符・引用符内の改行・BOM・CRLF）", () => {
    assert.deepEqual(parseCsv('\ufeffa,b\r\n"x,1","he said ""hi""\nok"\r\n'), [["a", "b"], ["x,1", 'he said "hi"\nok']]);
    assert.deepEqual(parseCsv("a,b\n1,2"), [["a", "b"], ["1", "2"]]);
  });
  test("取り込み: 不備は1問も入れず行番号つき／上書き／確認だけ(dry_run)／件数反映", async () => {
    const { env, admin } = await seeded();
    const H = "級・段,方向,番号,英文,和文,英単語,日本語の単語";
    let r = await admin.post("/api/admin/questions/import", { csv: `${H}\n20級,英日,1,I have a pen.,私はペンを持っています。,cat,猫\n` });
    assert.equal(r.status, 400);
    assert.match(r.data.errors[0].message, /見つかりません/);
    assert.equal(r.data.errors[0].row, 2);
    const before = (await env.DB.prepare("SELECT en_text FROM questions WHERE level_id=1 AND direction='en2ja' AND seq=1").first()).en_text;
    assert.notEqual(before, "I have a pen.");
    r = await admin.post("/api/admin/questions/import", { csv: `${H}\n20級,英日,1,I have a pen.,私はペンを持っています。,pen,ペン\n`, dry_run: true });
    assert.equal(r.status, 200); assert.deepEqual(r.data.keys, ["k20:en2ja:1"]);
    assert.equal((await env.DB.prepare("SELECT en_text FROM questions WHERE level_id=1 AND direction='en2ja' AND seq=1").first()).en_text, before);
    r = await admin.post("/api/admin/questions/import", { csv: `${H}\n20級,英日,1,I have a pen.,私はペンを持っています。,pen,ペン\n初段,英日,41,She plays tennis.,彼女はテニスをします。,plays,します\n` });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await env.DB.prepare("SELECT en_text FROM questions WHERE level_id=1 AND direction='en2ja' AND seq=1").first()).en_text, "I have a pen.");
    const lv = (await admin.get("/api/admin/questions/counts")).data.levels.find((l) => l.code === "d1");
    assert.deepEqual([lv.en2ja, lv.ja2en], [41, 40]);
    assert.equal((await env.DB.prepare("SELECT max_en2ja FROM levels WHERE code='d1'").first()).max_en2ja, 41);
    for (const csv of ["", `${H}\n`, `${H}\n99級,英日,1,a,あ,a,あ\n`, `${H}\n20級,英日,x,I have a pen.,私はペン,pen,ペン\n`, "a,b\n1,2\n",
      `${H}\n20級,英日,2,I have a pen.,私はペン,pen,ペン\n20級,英日,2,I have a cat.,私は猫,cat,猫\n`]) {
      assert.equal((await admin.post("/api/admin/questions/import", { csv })).status, 400, csv);
    }
    const big = [H, ...Array.from({ length: 251 }, (_, i) => `20級,英日,${i + 1},I have a pen.,私はペン,pen,ペン`)].join("\n");
    assert.equal((await admin.post("/api/admin/questions/import", { csv: big })).status, 400);
  });
  test("集計が記録と一致する（期間指定つき）", async () => {
    const { env, admin, s1, s2 } = await seeded();
    for (const cl of [s1, s2]) for (const seq of [1, 6]) {
      const v = await startRound(cl, "k20", "en2ja", seq);
      const a = await exactAnswers(env, v);
      if (cl === s1) a[Object.keys(a)[0]] = "ちがう";
      let r = await submit(cl, v, a);
      if (r.data.view.stage === "fillin") {
        r = await submit(cl, r.data.view, Object.fromEntries(r.data.view.items.map((i) => [String(i.rq_id), "bad"])));
        if (r.data.view.stage === "review") await submit(cl, r.data.view, Object.fromEntries(r.data.view.items.map((i) => [String(i.rq_id), "bad"])));
      }
    }
    const o = (await admin.get("/api/admin/overview?days=30")).data;
    assert.equal(o.students, 2); assert.equal(o.active_students, 2); assert.equal(o.rounds_answered, 4); assert.equal(o.accuracy, 90);
    assert.equal(o.ai_config.mode, "mock");
    const st = Object.fromEntries((await admin.get("/api/admin/students")).data.students.map((x) => [x.login_id, x]));
    assert.equal(st.stu1.accuracy, 80); assert.equal(st.stu2.accuracy, 100); assert.equal(st.stu1.rounds_n, 2);
    const det = (await admin.get(`/api/admin/students/${st.stu1.id}`)).data;
    assert.equal(det.weak.length, 2); assert.equal(det.by_level[0].accuracy, 80);
    assert.equal((await admin.get("/api/admin/students/99999")).status, 404);
    assert.deepEqual((await admin.get("/api/admin/hardest")).data.questions, []);
    assert.ok((await admin.get("/api/admin/usage")).data.days.length);
    // 期間外（過去の記録にする）は集計に出ない
    await env.DB.prepare("UPDATE attempts SET created_at=datetime('now','-100 days')").run();
    assert.equal((await admin.get("/api/admin/overview?days=30")).data.accuracy, null);
    assert.equal((await admin.get("/api/admin/overview?days=365")).data.accuracy, 90);
  });
  test("正答率の低い問題ランキング", async () => {
    const { env, admin, s1, s2 } = await seeded();
    for (let i = 0; i < 3; i++) {
      const cl = i % 2 ? s2 : s1;
      const v = await startRound(cl, "k20", "en2ja", 1);
      const a = await exactAnswers(env, v);
      a[Object.keys(a)[0]] = "ちがう";
      await submit(cl, v, a);
      await cl.post(`/api/rounds/${v.id}/abandon`);
    }
    const hard = (await admin.get("/api/admin/hardest")).data.questions;
    assert.equal(hard.length, 5);
    assert.deepEqual([hard[0].seq, hard[0].accuracy], [1, 0]);
    assert.ok(hard.slice(1).every((h) => h.accuracy === 100));
  });
  test("回答ログの書き出し（分割・数式のエスケープ）", async () => {
    const { env, admin, s1 } = await seeded();
    const v = await startRound(s1);
    const ans = await exactAnswers(env, v);
    ans[Object.keys(ans)[0]] = '=HYPERLINK("http://evil")';
    await submit(s1, v, ans);
    let r = (await admin.get("/api/admin/export/attempts?after_id=0&limit=3")).data;
    assert.equal(r.count, 3);
    assert.equal(r.header.length, 12);
    const r2 = (await admin.get(`/api/admin/export/attempts?after_id=${r.last_id}&limit=3`)).data;
    assert.equal(r2.count, 2);
    const all = r.csv + "\n" + r2.csv;
    assert.ok(all.includes(`"'=HYPERLINK`));
    assert.ok(!all.includes(",=HYPERLINK"));
    assert.equal((await admin.get(`/api/admin/export/attempts?after_id=${r2.last_id}&limit=3`)).data.count, 0);
  });
  test("セキュリティヘッダー・静的ファイル・404・ヘルスチェック", async () => {
    const { env } = await seeded();
    const c = new Client(env);
    const a = await c.get("/api/healthz");
    assert.deepEqual(a.data, { ok: true });
    assert.match(a.headers.get("Content-Security-Policy"), /default-src 'self'/);
    assert.equal(a.headers.get("X-Frame-Options"), "DENY");
    assert.equal(a.headers.get("Cache-Control"), "no-store");
    const idx = await c.get("/index.html");
    assert.equal(idx.data, "asset:/index.html");
    assert.equal(idx.headers.get("X-Content-Type-Options"), "nosniff");
    const nf = await c.get("/api/nope");
    assert.equal(nf.status, 404);
    assert.equal(typeof nf.data.error, "string");
  });
  test("サンプル問題（1,600問）が検証を通る", async () => {
    const env = makeEnv();
    const lines = SAMPLE_CSV.split("\n").filter(Boolean);
    assert.equal(lines.length, 2801);
    const { importCsv: imp } = await import("../src/importer.js");
    const { ensureSchema } = await import("../src/schema.js");
    await ensureSchema(env.DB);
    const r = await imp(env.DB, [lines[0], ...lines.slice(1, 201)].join("\n"), { dryRun: true });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.count, 200);
  });
});

describe("英日と日英で、別の問題を持てる", () => {
  const H = "級・段,方向,番号,英文,和文,英単語,日本語の単語";
  test("同じ級・番号でも、向きごとに別の問題が出る。件数と続きの番号も向きごとに管理される", async () => {
    const env = makeEnv();
    const anon = new Client(env);
    await anon.post("/api/setup", { setup_token: "setup-token-for-tests", password: "adminpass1" });
    const admin = new Client(env); await admin.login("admin", "adminpass1");
    const csv = [H, "20級,英日,1,I have a pen.,私はペンを持っています。,pen,ペン", "20級,英日,2,This is a cat.,これはねこです。,cat,ねこ",
      "20級,日英,1,She plays tennis every day.,彼女は毎日テニスをします。,plays,します"].join("\n");
    assert.equal((await admin.post("/api/admin/questions/import", { csv })).status, 200);
    await admin.post("/api/admin/users", { users: [{ login_id: "kid", password: "pass1234" }] });
    const kid = new Client(env); await kid.login("kid", "pass1234");
    const lv = Object.fromEntries((await kid.get("/api/levels")).data.levels.map((l) => [l.code, l]));
    assert.deepEqual(lv.k20.total, { en2ja: 2, ja2en: 1 });
    assert.deepEqual(lv.k20.max_seq, { en2ja: 2, ja2en: 1 });
    const counts = (await admin.get("/api/admin/questions/counts")).data.levels.find((l) => l.code === "k20");
    assert.deepEqual([counts.en2ja, counts.ja2en], [2, 1]);
    const a = await startRound(kid, "k20", "en2ja", 1);
    assert.deepEqual(a.items.map((i) => i.text), ["I have a pen.", "This is a cat."]);
    assert.equal((await submit(kid, a, await exactAnswers(env, a))).data.view.next, null);
    const b = await startRound(kid, "k20", "ja2en", 1);
    assert.deepEqual(b.items.map((i) => i.text), ["彼女は毎日テニスをします。"]);
    const lv2 = Object.fromEntries((await kid.get("/api/levels")).data.levels.map((l) => [l.code, l]));
    assert.deepEqual(lv2.k20.next, { en2ja: 3, ja2en: 1 });
    await kid.post(`/api/rounds/${b.id}/abandon`);
    const r = await kid.post("/api/rounds", { level_code: "k19", direction: "ja2en", start_seq: 1 });
    assert.equal(r.status, 404);
    assert.match(r.data.error, /日英には、1番以降の問題はまだありません/);
    assert.equal((await kid.post("/api/rounds", { level_code: "k20", direction: "ja2en", start_seq: 2 })).status, 404);
  });
  test("方向の列が無い／読めないCSVは取り込まない。英語表記・矢印表記は読める", async () => {
    const { admin } = await seeded();
    const noDir = "級・段,番号,英文,和文,英単語,日本語の単語\n20級,1,I have a pen.,私はペンを持っています。,pen,ペン";
    assert.equal((await admin.post("/api/admin/questions/import", { csv: noDir })).status, 400);
    const r = await admin.post("/api/admin/questions/import", { csv: `${H}\n20級,両方,1,I have a pen.,私はペンを持っています。,pen,ペン` });
    assert.equal(r.status, 400);
    assert.match(r.data.errors[0].message, /方向が読み取れません/);
    const ok = `${H}\n20級,en2ja,1,I have a pen.,私はペンを持っています。,pen,ペン\n20級,日→英,1,She plays tennis.,彼女はテニスをします。,plays,します`;
    assert.equal((await admin.post("/api/admin/questions/import", { csv: ok })).status, 200);
  });
  test("旧い形式のデータベース（問題が空）は、起動時に新しい形式へ自動で変わる／問題入りは消さない", async () => {
    const { D1Shim } = await import("./d1shim.mjs");
    const { ensureSchema, resetSchemaCache } = await import("../src/schema.js");
    const db = new D1Shim();
    await db.exec(`CREATE TABLE levels(id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, order_no INTEGER NOT NULL UNIQUE, total INTEGER NOT NULL DEFAULT 0, max_seq INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE questions(id INTEGER PRIMARY KEY, level_id INTEGER NOT NULL, seq INTEGER NOT NULL, en_text TEXT NOT NULL, ja_text TEXT NOT NULL, target_en TEXT NOT NULL, target_ja TEXT NOT NULL, grammar_note TEXT NOT NULL DEFAULT '', UNIQUE(level_id, seq));
      CREATE TABLE ai_logs(id INTEGER PRIMARY KEY, purpose TEXT, model TEXT, ok INTEGER, latency_ms INTEGER, error TEXT, created_at TEXT);`);
    resetSchemaCache();
    await ensureSchema(db);
    const cols = (await db.prepare("SELECT name FROM pragma_table_info('questions')").all()).results.map((r) => r.name);
    assert.ok(cols.includes("direction"));
    const lcols = (await db.prepare("SELECT name FROM pragma_table_info('levels')").all()).results.map((r) => r.name);
    for (const c of ["total_en2ja", "max_en2ja", "total_ja2en", "max_ja2en"]) assert.ok(lcols.includes(c), c);
    const db2 = new D1Shim();
    await db2.exec(`CREATE TABLE questions(id INTEGER PRIMARY KEY, level_id INTEGER, seq INTEGER, en_text TEXT, ja_text TEXT, target_en TEXT, target_ja TEXT, grammar_note TEXT);
      INSERT INTO questions(level_id,seq,en_text,ja_text,target_en,target_ja,grammar_note) VALUES (1,1,'a','あ','a','あ','');
      CREATE TABLE ai_logs(id INTEGER PRIMARY KEY);`);
    resetSchemaCache();
    await assert.rejects(() => ensureSchema(db2), /旧い形式/);
    resetSchemaCache();
  });
});


describe("英語の照合（区切り記号のゆれを許す）", () => {
  test("sell - sold - sold も、sell, sold, sold も、sell sold sold も、同じ答えとして扱う", async () => {
    const { same } = await import("../src/textnorm.js");
    for (const a of ["sell - sold - sold", "sell, sold, sold", "sell sold sold", "Sell-Sold-Sold", " sell ,sold , sold "]) assert.ok(same("en", a, "sell - sold - sold"), a);
    assert.ok(same("en", "forget forgot forgotten", "forget - forgot - forgot, forgotten") === false);
    assert.ok(same("en", "No thank you", "No, thank you."));
    assert.ok(!same("en", "sell sold", "sell - sold - sold"));
    assert.ok(!same("en", "", ""));
  });
});

describe("管理者: 問題の確認・修正・削除・書き出し", () => {
  test("一覧が出る。生徒は使えない", async () => {
    const { admin, s1 } = await seeded();
    const r = await admin.get("/api/admin/questions?level=k20&direction=en2ja");
    assert.equal(r.status, 200);
    assert.equal(r.data.questions.length, 40);
    assert.deepEqual(r.data.questions.map((q) => q.seq).slice(0, 3), [1, 2, 3]);
    assert.equal((await admin.get("/api/admin/questions?level=zz&direction=en2ja")).status, 404);
    assert.equal((await admin.get("/api/admin/questions?level=k20&direction=both")).status, 400);
    for (const [m, p] of [["get", "/api/admin/questions?level=k20&direction=en2ja"], ["post", "/api/admin/questions/update"], ["post", "/api/admin/questions/delete"], ["get", "/api/admin/export/questions"]])
      assert.equal((await s1[m](p, m === "post" ? {} : undefined)).status, 403, p);
  });

  test("修正すると、出題に反映される。不備のある修正は、理由つきで断る", async () => {
    const { env, admin, s1 } = await seeded();
    const q = (await admin.get("/api/admin/questions?level=k20&direction=en2ja")).data.questions[0];
    const ok = await admin.post("/api/admin/questions/update", { id: q.id, en_text: "I have a red pen.", ja_text: "私は赤いペンを持っています。", target_en: "red", target_ja: "赤い", grammar_note: "" });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    const v = await startRound(s1, "k20", "en2ja", 1);
    assert.equal(v.items[0].text, "I have a red pen.");
    const bad = [
      [{ target_en: "blue" }, /英単語が英文の中に/],
      [{ target_ja: "青い" }, /日本語の単語が和文の中に|見つかりません/],
      [{ en_text: "" }, /空にできません/],
      [{ ja_text: "あ".repeat(301) }, /300文字を超える/],
    ];
    for (const [patch, re] of bad) {
      const r = await admin.post("/api/admin/questions/update", { id: q.id, en_text: "I have a red pen.", ja_text: "私は赤いペンを持っています。", target_en: "red", target_ja: "赤い", grammar_note: "", ...patch });
      assert.equal(r.status, 400, JSON.stringify(patch));
      assert.match(r.data.error, re);
    }
    assert.equal((await admin.post("/api/admin/questions/update", { id: 99999999, en_text: "a", ja_text: "あ", target_en: "a", target_ja: "あ" })).status, 404);
    const again = (await admin.get("/api/admin/questions?level=k20&direction=en2ja")).data.questions[0];
    assert.equal(again.en_text, "I have a red pen."); // 断った修正で、内容は変わらない
  });

  test("削除すると、件数が減る。回答の記録がある問題は、削除できない", async () => {
    const { env, admin, s1 } = await seeded();
    const qs = (await admin.get("/api/admin/questions?level=k19&direction=ja2en")).data.questions;
    const last = qs[qs.length - 1];
    assert.equal((await admin.post("/api/admin/questions/delete", { id: last.id })).status, 200);
    const cnt = (await admin.get("/api/admin/questions/counts")).data.levels.find((l) => l.code === "k19");
    assert.deepEqual([cnt.en2ja, cnt.ja2en], [40, 39]);
    const lv = (await s1.get("/api/levels")).data.levels.find((l) => l.code === "k19");
    assert.deepEqual([lv.total.ja2en, lv.max_seq.ja2en], [39, 39]);
    // 出題されて、回答の記録がある問題は、削除できない
    const v = await startRound(s1, "k20", "en2ja", 1);
    const used = (await admin.get("/api/admin/questions?level=k20&direction=en2ja")).data.questions[0];
    const r = await admin.post("/api/admin/questions/delete", { id: used.id });
    assert.equal(r.status, 409);
    assert.match(r.data.error, /回答の記録があるため/);
    assert.equal((await admin.post("/api/admin/questions/delete", { id: 99999999 })).status, 404);
  });

  test("書き出したCSVを、そのまま取り込める（全問題・ページ分割）", async () => {
    const { admin } = await seeded();
    let after = 0, header = null; const rows = [];
    for (;;) {
      const r = (await admin.get(`/api/admin/export/questions?after_id=${after}&limit=500`)).data;
      header = r.header; if (!r.count) break;
      rows.push(...r.rows); after = r.last_id;
    }
    assert.equal(rows.length, 2800);
    assert.deepEqual(header.slice(0, 3), ["級・段", "方向", "番号"]);
    assert.deepEqual(rows[0].slice(0, 3), ["20級", "英日", 1]);
    const q = (x) => { x = String(x); return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
    const csv = [header.map(q).join(","), ...rows.slice(0, 200).map((r) => r.map(q).join(","))].join("\n");
    const dry = await admin.post("/api/admin/questions/import", { csv, dry_run: true });
    assert.equal(dry.status, 200, JSON.stringify(dry.data));
    assert.equal(dry.data.count, 200);
  });
});

describe("管理者: 問題を1問ずつ追加する", () => {
  const P = { level: "k20", direction: "en2ja", en_text: "I have a red pen.", ja_text: "私は赤いペンを持っています。", target_en: "red", target_ja: "赤い" };
  test("番号を省略すると、最後の次の番号に入る。件数・続きの番号・出題に反映される", async () => {
    const { admin, s1 } = await seeded();
    const list = (await admin.get("/api/admin/questions?level=k20&direction=en2ja")).data;
    assert.equal(list.next_seq, 41);
    const r = await admin.post("/api/admin/questions/create", P);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.seq, 41);
    const cnt = (await admin.get("/api/admin/questions/counts")).data.levels.find((l) => l.code === "k20");
    assert.deepEqual([cnt.en2ja, cnt.ja2en], [41, 40]);
    const lv = (await s1.get("/api/levels")).data.levels.find((l) => l.code === "k20");
    assert.deepEqual([lv.total.en2ja, lv.max_seq.en2ja], [41, 41]);
    const v = await startRound(s1, "k20", "en2ja", 41);
    assert.deepEqual(v.items.map((i) => i.text), ["I have a red pen."]);
  });
  test("番号を指定できる。すでにある番号・不備のある内容・存在しない級は、理由つきで断る", async () => {
    const { admin } = await seeded();
    assert.equal((await admin.post("/api/admin/questions/create", { ...P, seq: 100 })).data.seq, 100);
    const dup = await admin.post("/api/admin/questions/create", { ...P, seq: 5 });
    assert.equal(dup.status, 409);
    assert.match(dup.data.error, /5番は、すでにあります/);
    const cases = [
      [{ target_en: "blue" }, 400, /見つかりません/], [{ en_text: "" }, 400, /空にできません/], [{ seq: 0 }, 400, /1〜999/], [{ seq: 1000 }, 400, /1〜999/],
      [{ seq: 2.5 }, 400, /整数/], [{ direction: "both" }, 400, /方向/], [{ level: "zz" }, 404, /見つかりません/], [{ ja_text: "あ".repeat(301) }, 400, /300文字/],
    ];
    for (const [patch, status, re] of cases) {
      const r = await admin.post("/api/admin/questions/create", { ...P, seq: 101, ...patch });
      assert.equal(r.status, status, JSON.stringify(patch));
      assert.match(r.data.error, re);
    }
    const cnt = (await admin.get("/api/admin/questions/counts")).data.levels.find((l) => l.code === "k20");
    assert.equal(cnt.en2ja, 41); // 断った追加で、件数は増えていない（40 + 100番の1問）
  });
  test("問題が1問もない級にも、日英にも追加できる。生徒は使えない", async () => {
    const env = makeEnv();
    await new Client(env).post("/api/setup", { setup_token: "setup-token-for-tests", password: "adminpass1" });
    const admin = new Client(env); await admin.login("admin", "adminpass1");
    const r = await admin.post("/api/admin/questions/create", { level: "d15", direction: "ja2en", en_text: "He runs.", ja_text: "彼は走ります。", target_en: "runs", target_ja: "走り" });
    assert.equal(r.status, 200); assert.equal(r.data.seq, 1);
    const cnt = (await admin.get("/api/admin/questions/counts")).data.levels.find((l) => l.code === "d15");
    assert.deepEqual([cnt.en2ja, cnt.ja2en], [0, 1]);
    const { s1 } = await seeded();
    assert.equal((await s1.post("/api/admin/questions/create", P)).status, 403);
  });
});

describe("管理者: 生徒アカウントの削除", () => {
  const rowsOf = async (env, uid) => Object.fromEntries(await Promise.all(["attempts", "rounds", "progress", "sessions"].map(async (t) => [t, (await env.DB.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id=?`).bind(uid).first()).n])));
  test("IDを確認して削除すると、その生徒の記録がすべて消える。ほかの生徒は、そのまま", async () => {
    const { env, admin, s1, s2 } = await seeded();
    for (const c of [s1, s2]) { const v = await startRound(c, "k20", "en2ja", 1); await submit(c, v, await exactAnswers(env, v)); }
    const users = (await admin.get("/api/admin/students")).data.students;
    const u1 = users.find((u) => u.login_id === "stu1"), u2 = users.find((u) => u.login_id === "stu2");
    const before1 = await rowsOf(env, u1.id), before2 = await rowsOf(env, u2.id);
    assert.ok(before1.attempts > 0 && before1.rounds > 0 && before1.progress > 0 && before1.sessions > 0);
    // 確認のIDが違うと、削除しない
    const bad = await admin.post(`/api/admin/users/${u1.id}/delete`, { confirm: "stu2" });
    assert.equal(bad.status, 400); assert.match(bad.data.error, /一致しません/);
    assert.equal((await admin.post(`/api/admin/users/${u1.id}/delete`, {})).status, 400);
    assert.deepEqual(await rowsOf(env, u1.id), before1);
    // 削除
    assert.equal((await admin.post(`/api/admin/users/${u1.id}/delete`, { confirm: " stu1 " })).status, 200);
    assert.deepEqual(await rowsOf(env, u1.id), { attempts: 0, rounds: 0, progress: 0, sessions: 0 });
    assert.deepEqual(await rowsOf(env, u2.id), before2); // ほかの生徒の記録は、変わらない
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE id=?").bind(u1.id).first()).n, 0);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM round_questions rq LEFT JOIN rounds r ON r.id=rq.round_id WHERE r.id IS NULL").first()).n, 0); // 宙に浮いた記録がない
    assert.equal((await env.DB.prepare("PRAGMA foreign_key_check").all()).results.length, 0);
    // 削除された生徒は、使えない（ログイン中の画面も、新しいログインも）
    assert.equal((await s1.get("/api/levels")).status, 401);
    assert.equal((await new Client(env).login("stu1", "pass1234")).status, 401);
    // 集計から外れる。同じIDで、作り直せる
    assert.equal((await admin.get("/api/admin/students")).data.students.some((u) => u.login_id === "stu1"), false);
    const again = await admin.post("/api/admin/users", { users: [{ login_id: "stu1", password: "newpass12" }] });
    assert.equal(again.data.created.length, 1);
    assert.equal((await new Client(env).login("stu1", "newpass12")).status, 200);
  });
  test("管理者は削除できない。存在しない生徒は404。生徒は使えない", async () => {
    const { env, admin, s1 } = await seeded();
    const adminId = (await env.DB.prepare("SELECT id FROM users WHERE role='admin'").first()).id;
    assert.equal((await admin.post(`/api/admin/users/${adminId}/delete`, { confirm: "admin" })).status, 404);
    assert.equal((await admin.post("/api/admin/users/99999/delete", { confirm: "x" })).status, 404);
    assert.equal((await s1.post("/api/admin/users/1/delete", { confirm: "x" })).status, 403);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE role='admin'").first()).n, 1);
  });
});

describe("管理者のパスワード: 再設定（忘れたとき）と変更", () => {
  const TOKEN = "setup-token-for-tests";
  const fresh = async () => {
    const env = makeEnv();
    await new Client(env).post("/api/setup", { setup_token: TOKEN, password: "adminpass1" });
    const admin = new Client(env); await admin.login("admin", "adminpass1");
    return { env, admin };
  };
  test("忘れたとき: セットアップ用トークンで、新しいパスワードを決められる。古いパスワードと、ログイン中の画面は無効になる", async () => {
    const { env, admin } = await fresh();
    await admin.post("/api/admin/users", { users: [{ login_id: "kid", password: "pass1234" }] });
    const r = await new Client(env).post("/api/reset_admin", { setup_token: TOKEN, password: "brandnew99" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await new Client(env).login("admin", "adminpass1")).status, 401);
    assert.equal((await new Client(env).login("admin", "brandnew99")).status, 200);
    assert.equal((await admin.get("/api/admin/overview")).status, 401); // 古い画面（盗まれていた場合も）は、使えなくなる
    assert.equal((await new Client(env).login("kid", "pass1234")).status, 200); // 生徒は、そのまま
  });
  test("違うトークン・短いパスワード・管理者がまだ無い・トークン未設定は、断る。間違いが続くとロック", async () => {
    const { env } = await fresh();
    const c = new Client(env);
    assert.equal((await c.post("/api/reset_admin", { setup_token: "wrong", password: "brandnew99" })).status, 403);
    assert.equal((await c.post("/api/reset_admin", { setup_token: TOKEN, password: "short" })).status, 400);
    assert.equal((await new Client(env).login("admin", "adminpass1")).status, 200); // 断ったあとも、もとのパスワードのまま
    for (let i = 0; i < 4; i++) await c.post("/api/reset_admin", { setup_token: "wrong", password: "brandnew99" });
    const locked = await c.post("/api/reset_admin", { setup_token: TOKEN, password: "brandnew99" });
    assert.equal(locked.status, 429); // 正しいトークンでも、ロック中は通らない
    const empty = makeEnv();
    assert.equal((await new Client(empty).post("/api/reset_admin", { setup_token: TOKEN, password: "brandnew99" })).status, 409);
    const noTok = makeEnv({ SETUP_TOKEN: "" });
    assert.equal((await new Client(noTok).post("/api/reset_admin", { setup_token: "", password: "brandnew99" })).status, 403);
  });
  test("ログイン中の管理者が、自分のパスワードを変える（いまのパスワードの確認つき）", async () => {
    const { env, admin } = await fresh();
    assert.equal((await admin.post("/api/admin/change_password", { current_password: "wrongwrong", new_password: "changed123" })).status, 400);
    assert.equal((await admin.post("/api/admin/change_password", { current_password: "adminpass1", new_password: "short" })).status, 400);
    assert.equal((await admin.post("/api/admin/change_password", { current_password: "adminpass1", new_password: "adminpass1" })).status, 400);
    assert.equal((await admin.post("/api/admin/change_password", { current_password: "adminpass1", new_password: "changed123" })).status, 200);
    assert.equal((await new Client(env).login("admin", "adminpass1")).status, 401);
    assert.equal((await new Client(env).login("admin", "changed123")).status, 200);
    assert.equal((await admin.get("/api/admin/overview")).status, 200); // いまの画面は、そのまま使える
    for (let i = 0; i < 5; i++) await admin.post("/api/admin/change_password", { current_password: "nope", new_password: "whatever123" });
    assert.equal((await admin.post("/api/admin/change_password", { current_password: "changed123", new_password: "another123" })).status, 429); // 間違いが続くと、ロック
  });
  test("生徒は、パスワードの変更ができない", async () => {
    const { s1 } = await seeded();
    assert.equal((await s1.post("/api/admin/change_password", { current_password: "pass1234", new_password: "changed123" })).status, 403);
  });
});


describe("公開後の最初のアクセスでの、データベースの自動変換", () => {
  const OLD = `CREATE TABLE levels(id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, order_no INTEGER NOT NULL UNIQUE, total INTEGER NOT NULL DEFAULT 0, max_seq INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE questions(id INTEGER PRIMARY KEY, level_id INTEGER NOT NULL REFERENCES levels(id), seq INTEGER NOT NULL, en_text TEXT NOT NULL, ja_text TEXT NOT NULL, target_en TEXT NOT NULL, target_ja TEXT NOT NULL, grammar_note TEXT NOT NULL DEFAULT '', UNIQUE(level_id, seq));
    CREATE TABLE ai_logs(id INTEGER PRIMARY KEY, purpose TEXT, model TEXT, ok INTEGER, latency_ms INTEGER, error TEXT, created_at TEXT);`;
  test("本番と同じ旧形式（管理者あり・問題0件）から、アプリを通して、新形式になる。同時の最初のアクセスが重なっても、失敗しない", async () => {
    const { D1Shim } = await import("./d1shim.mjs");
    const { ensureSchema, resetSchemaCache } = await import("../src/schema.js");
    const db = new D1Shim();
    await db.exec(OLD);
    resetSchemaCache();
    // 同時に、複数のアクセスが、変換を始める場合（別々のWorkerが、同時に起動した状態）
    const results = await Promise.allSettled([1, 2, 3, 4].map(async () => { resetSchemaCache(); return ensureSchema(db); }));
    assert.deepEqual(results.map((r) => r.status), ["fulfilled", "fulfilled", "fulfilled", "fulfilled"], JSON.stringify(results.map((r) => r.reason && r.reason.message)));
    for (const [t, c] of [["questions", "direction"], ["levels", "total_en2ja"], ["levels", "max_en2ja"], ["levels", "total_ja2en"], ["levels", "max_ja2en"]])
      await db.prepare(`SELECT ${c} FROM ${t} LIMIT 1`).first();
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM levels").first()).n, 35);
    // 変換後の問題の取り込みが、できる
    const { importCsv } = await import("../src/importer.js");
    const r = await importCsv(db, "級・段,方向,番号,英文,和文,英単語,日本語の単語\n20級,英日,1,I have a pen.,私はペンを持っています。,pen,ペン\n20級,日英,1,I have a cat.,私はネコを飼っています。,cat,ネコ");
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal((await db.prepare("SELECT total_en2ja a, total_ja2en b FROM levels WHERE code='k20'").first()).a, 1);
    resetSchemaCache();
  });
});


describe("16段〜20段の取り除き", () => {
  test("新しいデータベースの級・段は、20級〜1級と初段〜15段の35個だけ", async () => {
    const env = makeEnv();
    const anon = new Client(env);
    await anon.post("/api/setup", { setup_token: "setup-token-for-tests", password: "adminpass1" });
    const admin = new Client(env); await admin.login("admin", "adminpass1");
    const names = (await admin.get("/api/admin/questions/counts")).data.levels.map((l) => l.name);
    assert.equal(names.length, 35);
    assert.deepEqual([names[0], names[19], names[20], names[21], names[34]], ["20級", "1級", "初段", "2段", "15段"]);
    const r = await admin.post("/api/admin/questions/import", { csv: "級・段,方向,番号,英文,和文,英単語,日本語の単語\n16段,英日,1,I run.,私は走ります。,run,走り" });
    assert.equal(r.status, 400);
    assert.match(r.data.errors[0].message, /級・段が読み取れません.*15段/);
  });
  test("すでに作られている16段〜20段は、使われていなければ消え、問題や記録があるものは、残る", async () => {
    const { D1Shim } = await import("./d1shim.mjs");
    const { ensureSchema, resetSchemaCache, levelDefs } = await import("../src/schema.js");
    const db = new D1Shim();
    resetSchemaCache(); await ensureSchema(db);
    // 以前の版と同じ、40個の級・段にする
    for (let n = 16; n <= 20; n++) await db.prepare("INSERT INTO levels(code,name,kind,order_no) VALUES (?,?,?,?)").bind(`d${n}`, `${n}段`, "dan", 20 + n).run();
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM levels").first()).n, 40);
    // 17段だけ、問題が入っている
    const id17 = (await db.prepare("SELECT id FROM levels WHERE code='d17'").first()).id;
    await db.prepare("INSERT INTO questions(level_id,direction,seq,en_text,ja_text,target_en,target_ja) VALUES (?,?,?,?,?,?,?)").bind(id17, "en2ja", 1, "I run.", "私は走ります。", "run", "走り").run();
    resetSchemaCache(); await ensureSchema(db);
    const codes = (await db.prepare("SELECT code FROM levels WHERE code IN ('d16','d17','d18','d19','d20') ORDER BY code").all()).results.map((r) => r.code);
    assert.deepEqual(codes, ["d17"]); // 使われていない4つは消え、問題のある17段は、残る
    assert.equal(levelDefs().length, 35);
    resetSchemaCache();
  });
});
