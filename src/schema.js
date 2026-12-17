// データベースの定義（D1 = SQLite）。無料枠では「書き込んだ行数」も制限されるため、索引は必要最小限にしている。
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users(
    id INTEGER PRIMARY KEY, login_id TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin','student')), label TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS sessions(
    token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS login_attempts(id INTEGER PRIMARY KEY, login_id TEXT NOT NULL, ip TEXT NOT NULL, ts INTEGER NOT NULL, ok INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ix_login_attempts ON login_attempts(login_id, ts)`,
  `CREATE TABLE IF NOT EXISTS levels(
    id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK(kind IN ('kyu','dan')), order_no INTEGER NOT NULL UNIQUE,
    total_en2ja INTEGER NOT NULL DEFAULT 0, max_en2ja INTEGER NOT NULL DEFAULT 0,
    total_ja2en INTEGER NOT NULL DEFAULT 0, max_ja2en INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS questions(
    id INTEGER PRIMARY KEY, level_id INTEGER NOT NULL REFERENCES levels(id),
    direction TEXT NOT NULL CHECK(direction IN ('en2ja','ja2en')),
    seq INTEGER NOT NULL CHECK(seq BETWEEN 1 AND 999), en_text TEXT NOT NULL, ja_text TEXT NOT NULL,
    target_en TEXT NOT NULL, target_ja TEXT NOT NULL, grammar_note TEXT NOT NULL DEFAULT '',
    UNIQUE(level_id, direction, seq))`,
  `CREATE TABLE IF NOT EXISTS progress(
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, level_id INTEGER NOT NULL REFERENCES levels(id),
    direction TEXT NOT NULL CHECK(direction IN ('en2ja','ja2en')), next_seq INTEGER NOT NULL,
    PRIMARY KEY(user_id, level_id, direction))`,
  `CREATE TABLE IF NOT EXISTS rounds(
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    level_id INTEGER NOT NULL REFERENCES levels(id), direction TEXT NOT NULL CHECK(direction IN ('en2ja','ja2en')),
    start_seq INTEGER NOT NULL, stage TEXT NOT NULL CHECK(stage IN ('answer','fillin','review','done','abandoned')),
    summary_json TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS ix_rounds_user ON rounds(user_id, stage)`,
  `CREATE TABLE IF NOT EXISTS round_questions(
    id INTEGER PRIMARY KEY, round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    question_id INTEGER NOT NULL REFERENCES questions(id), position INTEGER NOT NULL,
    s1_ok INTEGER, s1_answer TEXT, s2_ok INTEGER, s2_answer TEXT, s2_feedback TEXT,
    explanation TEXT, test_prompt TEXT, test_answer TEXT, s3_ok INTEGER, s3_answer TEXT, s3_feedback TEXT)`,
  `CREATE INDEX IF NOT EXISTS ix_rq_round ON round_questions(round_id)`,
  `CREATE TABLE IF NOT EXISTS attempts(
    id INTEGER PRIMARY KEY, round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, question_id INTEGER NOT NULL REFERENCES questions(id),
    direction TEXT NOT NULL, stage INTEGER NOT NULL CHECK(stage IN (1,2,3)), prompt_text TEXT NOT NULL,
    expected_text TEXT NOT NULL, answer_text TEXT NOT NULL, verdict TEXT NOT NULL CHECK(verdict IN ('correct','close','wrong')),
    is_correct INTEGER NOT NULL, judged_by TEXT NOT NULL CHECK(judged_by IN ('exact','ai','fallback')),
    feedback_text TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS ix_att_user ON attempts(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS ix_att_created ON attempts(created_at)`,
  `CREATE TABLE IF NOT EXISTS ai_logs(
    id INTEGER PRIMARY KEY, purpose TEXT NOT NULL, model TEXT NOT NULL, ok INTEGER NOT NULL,
    latency_ms INTEGER NOT NULL, error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS ix_ai_logs ON ai_logs(created_at)`,
];

export function levelDefs() {
  const out = [];
  let i = 1;
  for (let n = 20; n >= 1; n--) out.push([`k${n}`, `${n}級`, "kyu", i++]);
  for (let n = 1; n <= 15; n++) out.push([`d${n}`, n === 1 ? "初段" : `${n}段`, "dan", 20 + n]); // 初段〜15段（16段〜20段は、使わない）
  return out;
}

/** 列があるかを、ふつうのSELECTで確かめる（D1で使える、確実な方法。PRAGMAの特殊な書き方は使わない） */
async function hasColumn(db, table, col) {
  try {
    await db.prepare(`SELECT ${col} FROM ${table} LIMIT 1`).first();
    return true;
  } catch (e) {
    if (/no such column/i.test(String(e && e.message))) return false;
    throw e;
  }
}

/** 旧い形式（問題が英日・日英で共通）のデータベースを、新しい形式（向きごとに別の問題）へ変える。問題が1件も無いときだけ行う。
 *  同時に別のアクセスが同じ変換をしても、失敗にならないように、変換のあとで、もう一度確かめる。 */
async function migrate(db) {
  if (!(await hasColumn(db, "questions", "direction"))) {
    const n = await db.prepare("SELECT COUNT(*) AS n FROM questions").first();
    if (n.n > 0) throw new Error("旧い形式の問題データが残っています。管理者に連絡してください");
    const create = SCHEMA.find((x) => x.includes("CREATE TABLE IF NOT EXISTS questions("));
    try {
      await db.batch([db.prepare("DROP TABLE questions"), db.prepare(create)]);
    } catch (e) {
      if (!(await hasColumn(db, "questions", "direction"))) throw e;
    }
  }
  // 16段〜20段は使わなくなったので、問題も記録も無いものだけ、取り除く（あれば、そのまま残す）
  const unused = await db.prepare("SELECT COUNT(*) AS n FROM levels WHERE code IN ('d16','d17','d18','d19','d20')").first();
  if (unused.n > 0) {
    await db.prepare(`DELETE FROM levels WHERE code IN ('d16','d17','d18','d19','d20')
      AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.level_id=levels.id)
      AND NOT EXISTS (SELECT 1 FROM rounds r WHERE r.level_id=levels.id)
      AND NOT EXISTS (SELECT 1 FROM progress p WHERE p.level_id=levels.id)`).run();
  }
  for (const c of ["total_en2ja", "max_en2ja", "total_ja2en", "max_ja2en"]) {
    if (await hasColumn(db, "levels", c)) continue;
    try {
      await db.prepare(`ALTER TABLE levels ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0`).run();
    } catch (e) {
      if (!/duplicate column/i.test(String(e && e.message)) && !(await hasColumn(db, "levels", c))) throw e;
    }
  }
}

let ready = null; // 起動ごとに1回だけ確認する
export function ensureSchema(db) {
  if (!ready) {
    ready = (async () => {
      const t = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ai_logs'").first();
      if (!t) await db.batch(SCHEMA.map((s) => db.prepare(s)));
      await migrate(db);
      const n = await db.prepare("SELECT COUNT(*) AS n FROM levels").first();
      if (!n || n.n === 0) {
        await db.batch(levelDefs().map((l) => db.prepare("INSERT OR IGNORE INTO levels(code,name,kind,order_no) VALUES (?,?,?,?)").bind(...l)));
      }
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}
export const resetSchemaCache = () => { ready = null; };
