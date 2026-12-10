// 問題を1問ずつ確認・修正・削除する（管理者用）と、いまの問題をCSVに書き出すための処理。
import { ApiError } from "./util.js";
import { targetInSentence } from "./engine.js";

const MAX_LEN = 300;
const FIELDS = ["en_text", "ja_text", "target_en", "target_ja", "grammar_note"];

const clean = (s) => String(s ?? "").normalize("NFC").replace(/\s+/g, " ").trim();

export async function listQuestions(db, levelCode, direction) {
  if (!["en2ja", "ja2en"].includes(direction)) throw new ApiError(400, "方向は 英日 か 日英 を選んでください");
  const lv = await db.prepare("SELECT id, code, name FROM levels WHERE code=?").bind(String(levelCode ?? "")).first();
  if (!lv) throw new ApiError(404, "級・段が見つかりません");
  const rows = (await db.prepare("SELECT id, seq, en_text, ja_text, target_en, target_ja, grammar_note FROM questions WHERE level_id=? AND direction=? ORDER BY seq").bind(lv.id, direction).all()).results;
  return { level: { code: lv.code, name: lv.name }, direction, questions: rows, next_seq: rows.length ? Math.max(...rows.map((r) => r.seq)) + 1 : 1 };
}

/** 入力された1問ぶんの内容を、整えて検証する（修正・追加で共通） */
function validateFields(body) {
  const v = { en_text: clean(body.en_text), ja_text: clean(body.ja_text), target_en: clean(body.target_en), target_ja: clean(body.target_ja), grammar_note: clean(body.grammar_note) };
  if (!(v.en_text && v.ja_text && v.target_en && v.target_ja)) throw new ApiError(400, "英文・和文・英単語・日本語の単語は、空にできません");
  if (FIELDS.some((f) => [...v[f]].length > MAX_LEN)) throw new ApiError(400, `${MAX_LEN}文字を超える項目があります`);
  if (!targetInSentence(v.en_text, v.ja_text, v.target_en, v.target_ja))
    throw new ApiError(400, "英単語が英文の中に、または日本語の単語が和文の中に見つかりません（空欄問題が作れません）。単語は、文の中にあるとおりに書いてください");
  return v;
}

const recountSql = (where) => `UPDATE levels SET
    total_en2ja=(SELECT COUNT(*) FROM questions WHERE level_id=levels.id AND direction='en2ja'), max_en2ja=COALESCE((SELECT MAX(seq) FROM questions WHERE level_id=levels.id AND direction='en2ja'),0),
    total_ja2en=(SELECT COUNT(*) FROM questions WHERE level_id=levels.id AND direction='ja2en'), max_ja2en=COALESCE((SELECT MAX(seq) FROM questions WHERE level_id=levels.id AND direction='ja2en'),0)
  WHERE ${where}`;

/** 1問を追加する。番号を省略すると、その級・方向の、最後の番号の次になる */
export async function createQuestion(db, body) {
  const direction = body.direction;
  if (!["en2ja", "ja2en"].includes(direction)) throw new ApiError(400, "方向は 英日 か 日英 を選んでください");
  const lv = await db.prepare("SELECT id, name, max_en2ja, max_ja2en FROM levels WHERE code=?").bind(String(body.level ?? "")).first();
  if (!lv) throw new ApiError(404, "級・段が見つかりません");
  const next = (direction === "en2ja" ? lv.max_en2ja : lv.max_ja2en) + 1;
  const seq = body.seq === undefined || body.seq === null || body.seq === "" ? next : Number(body.seq);
  if (!Number.isInteger(seq) || seq < 1 || seq > 999) throw new ApiError(400, "番号は1〜999の整数にしてください");
  const v = validateFields(body);
  try {
    await db.batch([
      db.prepare("INSERT INTO questions(level_id,direction,seq,en_text,ja_text,target_en,target_ja,grammar_note) VALUES (?,?,?,?,?,?,?,?)").bind(lv.id, direction, seq, v.en_text, v.ja_text, v.target_en, v.target_ja, v.grammar_note),
      db.prepare(recountSql("id=?")).bind(lv.id),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message))) throw new ApiError(409, `${lv.name}の${direction === "en2ja" ? "英日" : "日英"}の${seq}番は、すでにあります。番号を変えるか、一覧の「編集」で直してください`);
    throw e;
  }
  const row = await db.prepare("SELECT id FROM questions WHERE level_id=? AND direction=? AND seq=?").bind(lv.id, direction, seq).first();
  return { id: row.id, level: lv.name, direction, seq, ...v };
}

export async function updateQuestion(db, body) {
  const id = Number(body.id);
  const q = await db.prepare("SELECT q.id, q.level_id, q.direction, q.seq, l.name AS level FROM questions q JOIN levels l ON l.id=q.level_id WHERE q.id=?").bind(id).first();
  if (!q) throw new ApiError(404, "問題が見つかりません");
  const v = validateFields(body);
  await db.prepare("UPDATE questions SET en_text=?, ja_text=?, target_en=?, target_ja=?, grammar_note=? WHERE id=?").bind(v.en_text, v.ja_text, v.target_en, v.target_ja, v.grammar_note, id).run();
  return { id, level: q.level, direction: q.direction, seq: q.seq, ...v };
}

export async function deleteQuestion(db, id) {
  id = Number(id);
  const q = await db.prepare("SELECT id, level_id FROM questions WHERE id=?").bind(id).first();
  if (!q) throw new ApiError(404, "問題が見つかりません");
  const used = await db.prepare("SELECT 1 AS x FROM round_questions WHERE question_id=? LIMIT 1").bind(id).first();
  if (used) throw new ApiError(409, "この問題には、生徒の回答の記録があるため、削除できません。内容を直す場合は「編集」を使ってください");
  await db.batch([
    db.prepare("DELETE FROM questions WHERE id=?").bind(id),
    db.prepare(recountSql("id=?")).bind(q.level_id),
  ]);
  return { ok: true };
}

export const QUESTION_CSV_HEADER = ["級・段", "方向", "番号", "英文", "和文", "英単語", "日本語の単語", "文法メモ"];

/** いまの問題を、取り込み用と同じ形式で、500件ずつ書き出す（直して、取り込み直すため） */
export async function exportQuestions(db, afterId, limit) {
  const rows = (await db.prepare(`SELECT q.id, l.name AS level, q.direction, q.seq, q.en_text, q.ja_text, q.target_en, q.target_ja, q.grammar_note
      FROM questions q JOIN levels l ON l.id=q.level_id WHERE q.id>? ORDER BY q.id LIMIT ?`).bind(afterId, limit).all()).results;
  return {
    header: QUESTION_CSV_HEADER,
    rows: rows.map((r) => [r.level, r.direction === "en2ja" ? "英日" : "日英", r.seq, r.en_text, r.ja_text, r.target_en, r.target_ja, r.grammar_note]),
    count: rows.length,
    last_id: rows.length ? rows[rows.length - 1].id : afterId,
  };
}
