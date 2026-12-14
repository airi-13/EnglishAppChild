"""ブラウザ(Chromium)で、初期設定から生徒・管理者の操作までを通しで確認する。  python3 test/ui.py"""
import csv, io, os, re, sqlite3, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.environ.get("SHOTS", "/home/claude/shots_cf")
PORT = 5078
BASE = f"http://127.0.0.1:{PORT}"
problems = []
PROMPT = [""]   # prompt() の入力欄に入れる文字


def check(cond, msg):
    print(("  OK  " if cond else "  NG  ") + msg)
    if not cond:
        problems.append(msg)


def main():
    os.makedirs(SHOTS, exist_ok=True)
    tmp = tempfile.TemporaryDirectory()
    dbf = os.path.join(tmp.name, "ui.db")
    env = dict(os.environ, DB_FILE=dbf, AI_MODE="mock", PORT=str(PORT), SETUP_TOKEN="ui-setup-token", PBKDF2_ITERS="3000")
    srv = subprocess.Popen(["node", "--no-warnings", "dev/server.mjs"], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + "/api/healthz", timeout=1); break
            except Exception:
                time.sleep(0.2)
        with sync_playwright() as p:
            br = p.chromium.launch()
            errs = []

            def newpage(w=1100, h=900):
                pg = br.new_context(viewport={"width": w, "height": h}, locale="ja-JP").new_page()
                pg.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
                pg.on("console", lambda m: errs.append(f"console.{m.type}: {m.text}") if m.type == "error" and "fonts.g" not in m.text and "ERR_" not in m.text and "Failed to load resource" not in m.text else None)
                pg.on("dialog", lambda d: d.accept(PROMPT[0]) if d.type == "prompt" else d.accept())
                return pg

            ad = newpage()
            ad.goto(BASE)
            ad.wait_for_selector("text=はじめての設定です")
            check(True, "初期設定: 管理者が未作成のとき、設定画面が出る")
            ad.screenshot(path=f"{SHOTS}/cf_setup.png")
            ad.fill("#setup_token", "wrong-token"); ad.fill("#setup_pw", "adminpass1"); ad.fill("#setup_pw2", "adminpass1")
            ad.click("button:has-text('管理者を作る')"); ad.wait_for_selector(".banner.err")
            check("トークンが違います" in ad.inner_text(".banner.err"), "初期設定: 違うトークンは拒否される")
            ad.fill("#setup_token", "ui-setup-token"); ad.fill("#setup_pw2", "different1")
            ad.click("button:has-text('管理者を作る')")
            check("一致しません" in ad.inner_text(".banner.err"), "初期設定: パスワードの不一致を検出")
            ad.fill("#setup_pw2", "adminpass1"); ad.click("button:has-text('管理者を作る')")
            ad.wait_for_selector("text=管理者を作りました")
            ad.fill("#login_id", "admin"); ad.fill("#password", "adminpass1"); ad.click("button:has-text('ログイン')")
            ad.wait_for_selector("text=ダッシュボード")
            check(ad.locator(".stat").count() >= 8, "管理者: ログインしてダッシュボードが出る")

            # AI接続チェック（簡易モード）
            ad.click("button:has-text('AI接続チェック')"); ad.wait_for_selector("text=AIにつながっています")
            check(True, "管理者: AI接続チェックのボタンが動く（簡易モード）")
            # 期間の切り替え
            ad.select_option("select[aria-label='集計する期間']", "90"); ad.wait_for_selector(".stat")
            check(ad.locator("select[aria-label='集計する期間']").input_value() == "90", "管理者: 集計期間を切り替えられる")

            # サンプル問題（1,600問）を画面から取り込む
            ad.click(".tabs >> text=問題データ"); ad.click("#samplebtn")
            ad.wait_for_selector("text=3200問を取り込みました", timeout=90000)
            check(True, "管理者: サンプル3,200問（1,600問×英日・日英）を、分割して取り込める")
            ad.wait_for_timeout(1500)
            check(ad.locator(".cols div.zero").count() == 0 and "20級：英日40／日英40" in ad.inner_text(".cols"), "管理者: 全40級・段が各40問になっている")
            ad.screenshot(path=f"{SHOTS}/cf_admin_questions.png", full_page=True)
            # 問題の確認・修正・書き出し
            ad.select_option("#qb_level", "k20"); ad.select_option("#qb_dir", "en2ja"); ad.click("#qb_show"); ad.wait_for_selector("#qb_table")
            check(ad.locator("#qb_table tbody tr").count() == 40, "管理者: 問題の一覧（20級・英日）に40問が出る")
            first = ad.locator("#qb_table tbody tr").first
            first.locator("text=編集").click()
            ed = ad.locator("#qb_table tbody tr").first.locator("input")
            check(ed.count() == 4, "管理者: 編集欄（英文・和文・英単語・日本語の単語）が出る")
            ed.nth(1).fill("これは修正した文です。"); ed.nth(3).fill("修正")
            ad.locator("#qb_table tbody tr").first.locator("text=保存").click(); ad.wait_for_selector("text=を保存しました")
            check("これは修正した文です。" in ad.locator("#qb_table tbody tr").first.inner_text(), "管理者: 1問を修正して保存できる")
            ad.locator("#qb_table tbody tr").first.locator("text=編集").click()
            ed = ad.locator("#qb_table tbody tr").first.locator("input"); ed.nth(2).fill("zzzzz")
            ad.locator("#qb_table tbody tr").first.locator("text=保存").click(); ad.wait_for_selector(".banner.err")
            check("見つかりません" in ad.inner_text(".banner.err"), "管理者: 文の中に無い単語は、理由つきで断られる")
            ad.locator("#qb_table tbody tr").first.locator("text=やめる").click()
            with ad.expect_download() as dlq:
                ad.click("#exportq")
            qrows = list(csv.reader(io.StringIO(open(dlq.value.path(), encoding="utf-8-sig").read())))
            check(qrows[0][:3] == ["級・段", "方向", "番号"] and len(qrows) == 3201, f"管理者: いまの問題をCSVでダウンロードできる（{len(qrows) - 1}問）")
            # 1問を追加する
            ad.select_option("#qb_level", "k19"); ad.select_option("#qb_dir", "en2ja"); ad.click("#qb_show"); ad.wait_for_selector("#qb_addform")
            check(ad.input_value("#qa_seq") == "41", "管理者: 追加欄の番号に、次の番号（41）が入っている")
            ad.fill("#qa_en", "I have a red pen."); ad.fill("#qa_ja", "私は赤いペンを持っています。"); ad.fill("#qa_te", "blue"); ad.fill("#qa_tj", "赤い")
            ad.click("#qa_add"); ad.wait_for_selector(".banner.err")
            check("見つかりません" in ad.inner_text(".banner.err"), "管理者: 単語が文の中に無い追加は、理由つきで断られる")
            ad.fill("#qa_te", "red"); ad.click("#qa_add"); ad.wait_for_selector("text=41番を追加しました")
            check(ad.locator("#qb_table tbody tr").count() == 41 and "I have a red pen." in ad.locator("#qb_table tbody tr").last.inner_text(), "管理者: 1問を追加すると、一覧の最後に41問目が出る")
            check(sqlite3.connect(dbf).execute("SELECT total_en2ja FROM levels WHERE code='k19'").fetchone()[0] == 41, "管理者: 追加すると、その級の件数も41になる")
            # 不備のあるCSV
            bad = os.path.join(tmp.name, "bad.csv")
            open(bad, "w", encoding="utf-8").write("級・段,方向,番号,英文,和文,英単語,日本語の単語\n20級,英日,1,I have a pen.,私はペンを持っています。,cat,猫\n")
            ad.set_input_files("#csvfile", bad); ad.click("button:has-text('取り込む')")
            ad.wait_for_selector("text=1問も取り込んでいません")
            check("1問も取り込んでいません" in ad.inner_text(".banner.err"), "管理者: 不備のあるCSVは取り込まれず、理由が出る")
            # ファイル内の重複（別の分割をまたぐ）
            dup = os.path.join(tmp.name, "dup.csv")
            rows = ["級・段,方向,番号,英文,和文,英単語,日本語の単語"] + [f"19級,英日,{i},I have a pen.,私はペンを持っています。,pen,ペン" for i in range(1, 201)] + ["19級,英日,1,I have a cat.,私は猫を持っています。,cat,猫"]
            open(dup, "w", encoding="utf-8").write("\n".join(rows))
            ad.set_input_files("#csvfile", dup); ad.click("button:has-text('取り込む')")
            ad.wait_for_selector("text=ファイル内で重複しています")
            check("1問も取り込んでいません" in ad.inner_text(".banner.err"), "管理者: 分割をまたぐ重複も検出できる")
            check(sqlite3.connect(dbf).execute("SELECT COUNT(*) FROM questions WHERE level_id=(SELECT id FROM levels WHERE code='k19') AND en_text='I have a cat.'").fetchone()[0] == 0, "管理者: 重複があるファイルは、途中まで書き込まれていない")

            # 生徒の登録
            ad.click(".tabs >> text=生徒")
            ad.fill("textarea", "kid01,テスト太郎\nkid02,テスト花子\nbad id,x")
            ad.click("button:has-text('登録する')"); ad.wait_for_selector("pre.cred")
            creds = {l.split("\t")[0]: l.split("\t")[1] for l in ad.inner_text("pre.cred").splitlines() if "\t" in l}
            check(set(creds) == {"kid01", "kid02"} and all(len(v) == 8 for v in creds.values()), "管理者: 生徒2人が登録され、パスワードが1度だけ表示される")
            check(ad.locator(".banner.err").count() == 1, "管理者: 不正なID(bad id)はエラー表示")

            # 生徒
            st = newpage(1000, 900)
            st.goto(BASE)
            st.fill("#login_id", "kid01"); st.fill("#password", "wrong"); st.click("button:has-text('ログイン')")
            st.wait_for_selector(".banner.err")
            check("違います" in st.inner_text(".banner.err"), "生徒: 間違ったパスワードでエラーが出る")
            st.fill("#password", creds["kid01"]); st.click("button:has-text('ログイン')")
            st.wait_for_selector(".ladder")
            check(st.locator(".chip").count() == 40, "生徒: 級・段の帯が40個表示される")
            st.locator(".chip", has_text=re.compile(r"^20級")).click()
            st.click("button:has-text('問題を出す')"); st.wait_for_selector(".q")
            check(st.locator(".q").count() == 5, "生徒: 5問が表示される")
            st.click("button:has-text('答えを送る')")
            check(st.locator(".banner.err").count() == 1, "生徒: 未回答のままだと送れず、案内が出る")
            con = sqlite3.connect(dbf); con.row_factory = sqlite3.Row
            rid = con.execute("SELECT id FROM rounds ORDER BY id DESC LIMIT 1").fetchone()[0]
            rows = con.execute("SELECT rq.id rq_id, q.* FROM round_questions rq JOIN questions q ON q.id=rq.question_id WHERE rq.round_id=? ORDER BY rq.position", (rid,)).fetchall()
            xss = "<img src=x onerror=window.__xss=1>"
            for i, r in enumerate(rows):
                st.fill(f'[data-rq="{r["rq_id"]}"]', xss if i == 0 else ("ぜんぜん違う" if i == 1 else r["ja_text"]))
            st.click("button:has-text('答えを送る')"); st.wait_for_selector("text=空欄に入る単語")
            check(st.locator(".q").count() == 2 and st.locator(".blank").count() == 2, "生徒: 間違えた2問だけが空欄補充で出る")
            check(not st.evaluate("() => window.__xss"), "セキュリティ: 入力したHTMLタグが実行されない")
            st.screenshot(path=f"{SHOTS}/cf_fillin.png", full_page=True)
            st.fill(f'[data-rq="{rows[0]["rq_id"]}"]', rows[0]["target_ja"]); st.fill(f'[data-rq="{rows[1]["rq_id"]}"]', "まちがい")
            st.click("button:has-text('答えを送る')"); st.wait_for_selector("text=確認テスト")
            check(st.locator(".banner.ok").count() == 1 and st.locator(".expl").count() == 1, "生徒: 補足説明（正解の単語）と解説（不正解の単語）が出る")
            st.fill(f'[data-rq="{rows[1]["rq_id"]}"]', rows[1]["ja_text"]); st.click("button:has-text('テストの答えを送る')")
            st.wait_for_selector("text=今回の結果")
            check(st.locator("text=覚える単語リスト").count() == 1 and st.locator(".pill.ok").count() == 3, "生徒: まとめと結果（一発正解3問）が出る")
            check(not st.evaluate("() => window.__xss"), "セキュリティ: 結果画面でもタグは実行されない")
            st.screenshot(path=f"{SHOTS}/cf_done.png", full_page=True)
            st.click("button:has-text('続きの問題へ')"); st.wait_for_selector("button:has-text('答えを送る')")
            check("No.6〜10" in st.inner_text("h2"), "生徒: 続きの問題がNo.6〜10で出る")
            st.click("button:has-text('ホームにもどる')"); st.wait_for_selector("text=途中の問題があります")
            st.click("button:has-text('つづける')"); st.wait_for_selector(".q")
            check(st.locator(".q").count() == 5, "生徒: 途中の問題を再開できる")

            ph = newpage(375, 740)
            ph.goto(BASE); ph.fill("#login_id", "kid02"); ph.fill("#password", creds["kid02"]); ph.click("button:has-text('ログイン')")
            ph.wait_for_selector(".ladder"); ph.click("text=日英（日→英）"); ph.locator(".chip", has_text="初段").click()
            ph.click("button:has-text('問題を出す')"); ph.wait_for_selector(".q")
            check(not ph.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 1"), "スマホ幅(375px): 横にはみ出さない")
            ph.screenshot(path=f"{SHOTS}/cf_mobile.png", full_page=True)

            # 管理者: 集計・書き出し・停止
            ad.click(".tabs >> text=生徒"); ad.wait_for_selector("table")
            row1 = ad.locator("tr", has_text="kid01")
            check("60%" in row1.inner_text(), "管理者: kid01の正答率が60%（5問中3問正解）と集計されている")
            row1.locator("text=くわしく").click(); ad.wait_for_selector("text=よく間違える問題")
            check(ad.locator("table").count() >= 3, "管理者: 生徒の詳細（級別正答率・間違えた問題）が出る")
            ad.screenshot(path=f"{SHOTS}/cf_admin_detail.png", full_page=True)
            ad.click(".tabs >> text=生徒"); ad.wait_for_selector("table")
            with ad.expect_download() as dl:
                ad.click("#exportbtn")
            body = open(dl.value.path(), encoding="utf-8-sig").read()
            rows_csv = list(csv.reader(io.StringIO(body)))
            n_att = con.execute("SELECT COUNT(*) FROM attempts").fetchone()[0]
            check(rows_csv[0][:2] == ["日時", "ID"] and len(rows_csv) == n_att + 1, f"管理者: 回答ログCSVに全{n_att}件が書き出される")
            ad.click(".tabs >> text=利用状況"); ad.wait_for_selector("table")
            ad.click(".tabs >> text=間違いの多い問題"); ad.wait_for_selector(".card")
            ad.click(".tabs >> text=生徒"); ad.wait_for_selector("table")
            ad.locator("tr", has_text="kid02").locator("button:has-text('停止')").click(); ad.wait_for_selector("text=停止中")
            p3 = newpage(); p3.goto(BASE); p3.fill("#login_id", "kid02"); p3.fill("#password", creds["kid02"]); p3.click("button:has-text('ログイン')")
            p3.wait_for_selector(".banner.err")
            check(True, "管理者: 停止した生徒はログインできない")
            # 生徒の削除（確認のID入力つき）
            ad.click(".tabs >> text=生徒"); ad.wait_for_selector("table"); ad.fill("textarea", "kid99,削除テスト"); ad.click("button:has-text('登録する')"); ad.wait_for_selector("pre.cred")
            ad.click(".tabs >> text=生徒"); ad.wait_for_selector("tr:has-text('kid99')")
            PROMPT[0] = "wrong"; ad.locator("tr", has_text="kid99").locator("button:has-text('削除')").click(); ad.wait_for_timeout(700)
            check(ad.locator("tr", has_text="kid99").count() == 1, "管理者: 確認のIDが違うと、生徒は削除されない")
            PROMPT[0] = "kid99"; ad.locator("tr", has_text="kid99").locator("button:has-text('削除')").click()
            ad.wait_for_function("() => ![...document.querySelectorAll('tr')].some(r => r.textContent.includes('kid99'))")
            check(sqlite3.connect(dbf).execute("SELECT COUNT(*) FROM users WHERE login_id='kid99'").fetchone()[0] == 0, "管理者: IDを入力して削除すると、生徒が削除される")
            st.click("button:has-text('ログアウト')"); st.wait_for_selector("#login_id")
            check(True, "生徒: ログアウトするとログイン画面に戻る")
            # 管理者のパスワード: ダッシュボードから変更 → ログイン画面から「忘れた」再設定
            ad.click(".tabs >> text=ダッシュボード"); ad.wait_for_selector("#cp_cur")
            ad.fill("#cp_cur", "adminpass1"); ad.fill("#cp_new", "adminpass2"); ad.fill("#cp_new2", "different9"); ad.click("#cp_btn"); ad.wait_for_selector("text=一致しません")
            check(True, "管理者: 新しいパスワードが一致しないと、変更されない")
            ad.fill("#cp_cur", "wrongwrong"); ad.fill("#cp_new2", "adminpass2"); ad.click("#cp_btn"); ad.wait_for_selector("text=いまのパスワードが違います")
            check(True, "管理者: いまのパスワードが違うと、変更されない")
            ad.fill("#cp_cur", "adminpass1"); ad.click("#cp_btn"); ad.wait_for_selector("text=パスワードを変えました")
            check(True, "管理者: ダッシュボードで、パスワードを変えられる")
            rp = newpage(); rp.goto(BASE); rp.fill("#login_id", "admin"); rp.fill("#password", "adminpass1"); rp.click("button:has-text('ログイン')"); rp.wait_for_selector(".banner.err")
            check("違います" in rp.inner_text(".banner.err"), "管理者: 変更前のパスワードでは、ログインできない")
            rp.fill("#password", "adminpass2"); rp.click("button:has-text('ログイン')"); rp.wait_for_selector("text=ダッシュボード")
            check(True, "管理者: 新しいパスワードで、ログインできる")
            fp = newpage(); fp.goto(BASE); fp.click("#forgot"); fp.wait_for_selector("#reset_token")
            fp.fill("#reset_token", "wrong-token"); fp.fill("#reset_pw", "adminpass3"); fp.fill("#reset_pw2", "adminpass3"); fp.click("button:has-text('パスワードを再設定する')"); fp.wait_for_selector(".banner.err")
            check("トークンが違います" in fp.inner_text(".banner.err"), "管理者: 違うトークンでは、再設定できない")
            fp.fill("#reset_token", "ui-setup-token"); fp.click("button:has-text('パスワードを再設定する')"); fp.wait_for_selector("text=再設定しました")
            check(True, "管理者: セットアップ用トークンで、パスワードを再設定できる")
            fp.fill("#login_id", "admin"); fp.fill("#password", "adminpass3"); fp.click("button:has-text('ログイン')"); fp.wait_for_selector("text=ダッシュボード")
            check(True, "管理者: 再設定したパスワードで、ログインできる")
            rp.reload(); rp.wait_for_selector("#login_id")
            check(True, "管理者: 再設定すると、古いログイン状態は、無効になる")
            check(not errs, "ブラウザのエラー（pageerror/console error）が0件" + (f"  ← {errs[:3]}" if errs else ""))
            br.close()
    finally:
        srv.terminate(); tmp.cleanup()
    print("\n結果:", "合格" if not problems else f"不合格 {problems}")
    sys.exit(0 if not problems else 1)


if __name__ == "__main__":
    main()
