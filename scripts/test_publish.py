"""公開スクリプトの確認（ローカルの仮のリモートで、1コマンド更新まで）。  python3 scripts/test_publish.py"""
import os, shutil, subprocess, sys, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ignore = shutil.ignore_patterns(".git", "node_modules", "__pycache__", ".env", "*.db")
FAKE = "AQ" + "." + "TestKey" + "x" * 30
fails = []


def run(args, cwd, env=None):
    e = {k: v for k, v in os.environ.items() if not k.startswith("GITHUB_")}
    e.update(env or {})
    return subprocess.run(args, cwd=cwd, env=e, capture_output=True, text=True)


def check(c, m):
    print(("  OK  " if c else "  NG  ") + m)
    if not c: fails.append(m)


with tempfile.TemporaryDirectory() as d:
    remote, repo, new = [os.path.join(d, x) for x in ("remote.git", "repo", "new")]
    subprocess.run(["git", "init", "--bare", "-q", remote], check=True)
    shutil.copytree(ROOT, repo, ignore=ignore)
    r = run([sys.executable, "scripts/publish_github.py", remote, "--yes", "--user-name", "t", "--user-email", "t@e.com"], repo)
    check(r.returncode == 0, "最初の公開ができる")
    shutil.copytree(ROOT, new, ignore=ignore)
    open(os.path.join(new, "NEW_FILE.md"), "w", encoding="utf-8").write("new")
    open(os.path.join(new, ".env"), "w", encoding="utf-8").write("GEMINI_API_KEY=" + FAKE + "\n")  # 新しいフォルダに .env があっても、コピーされない
    r = run([sys.executable, "scripts/publish_github.py", "--update", "--sync-from", new, "--yes"], repo)
    check(r.returncode == 0, "1コマンドで更新できる: " + (r.stdout + r.stderr)[-200:])
    files = subprocess.run(["git", "--git-dir", remote, "ls-tree", "-r", "--name-only", "main"], capture_output=True, text=True).stdout.split()
    check("NEW_FILE.md" in files, "新しいファイルが、リモートに届いている")
    check(".env" not in files and not os.path.exists(os.path.join(repo, ".env")), ".env はコピーも送信もされない")
    n = subprocess.run(["git", "--git-dir", remote, "rev-list", "--count", "main"], capture_output=True, text=True).stdout.strip()
    check(n == "2", "コミットが2つになっている")
    # 秘密情報が含まれていたら、中止する
    open(os.path.join(new, "leak.py"), "w", encoding="utf-8").write("KEY = '" + FAKE + "'\n")
    r = run([sys.executable, "scripts/publish_github.py", "--update", "--sync-from", new, "--yes"], repo)
    check(r.returncode == 1 and "公開を中止" in r.stdout, "秘密情報があると中止する")
    n2 = subprocess.run(["git", "--git-dir", remote, "rev-list", "--count", "main"], capture_output=True, text=True).stdout.strip()
    check(n2 == "2", "中止したときは、何も送られない")
    # Gitのリポジトリではない場所では、--update は使えない
    plain = os.path.join(d, "plain")
    shutil.copytree(ROOT, plain, ignore=ignore)
    r = run([sys.executable, "scripts/publish_github.py", "--update", "--yes"], plain)
    check(r.returncode == 1 and "リポジトリではありません" in r.stdout, "リポジトリではない場所では、案内を出す")
print("\n結果:", "合格" if not fails else f"不合格 {fails}")
sys.exit(1 if fails else 0)
