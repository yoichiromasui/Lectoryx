#!/usr/bin/env python3
"""
テストのページ（tests/smoke.html・tests/offline.html）をヘッドレス Chrome で開き、結果を表示する
（画面のない環境・クラウドの開発環境用。ブラウザで開いて見るのと同じテスト）

    pip install websocket-client          # 初回のみ
    python tests/run_page.py tests/smoke.html
    python tests/run_page.py tests/offline.html --all

  開発用サーバ（http://localhost:8000/）が動いていなければ、tools/serve.py をこの間だけ起動する。
  ページのタイトルが PASS n / FAIL … になるまで実時間で待ち（--virtual-time-budget は使わない。CLAUDE.md 6.7）、
  失敗した項目を表示する。終了コード 0 = すべて成功。
  Chrome の場所は環境変数 CHROME（なければ CHROME_PATH）で指定できる。
"""
import argparse
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import json

try:
    import websocket
except ImportError:
    sys.exit('websocket-client が必要です: pip install websocket-client')

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def find_chrome():
    for p in [os.environ.get('CHROME'), os.environ.get('CHROME_PATH'),
              r'C:\Program Files\Google\Chrome\Application\chrome.exe',
              r'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
              '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
              '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']:
        if p and os.path.exists(p):
            return p
    return shutil.which('google-chrome') or shutil.which('chromium') or shutil.which('chrome') or 'chrome'


def under_rosetta():
    """Apple Silicon の Mac で、Intel 版の Python（Rosetta）として動いているか"""
    if sys.platform != 'darwin':
        return False
    try:
        r = subprocess.run(['sysctl', '-n', 'sysctl.proc_translated'], capture_output=True, text=True)
        return r.stdout.strip() == '1'
    except OSError:
        return False


def chrome_cmd(path):
    """Chrome を起動するコマンドの先頭。
    Intel 版の Python から起動すると Chrome も Intel 版（Rosetta）で動き、遅くて PDF の描画やタイミングを見るテストが失敗する
    （2026-11、pyenv の Python 3.9 で確認）ので、Apple Silicon 版で起動する。"""
    return ['arch', '-arm64', path] if under_rosetta() else [path]


def chrome_flags():
    """Linux のコンテナ（クラウドの開発環境）向けの指定"""
    f = []
    if hasattr(os, 'geteuid') and os.geteuid() == 0:
        f.append('--no-sandbox')             # root では Chrome の sandbox を使えない
    if sys.platform.startswith('linux'):
        f.append('--disable-dev-shm-usage')  # /dev/shm が小さいコンテナ用
    return f


def reachable(url):
    try:
        urllib.request.urlopen(url, timeout=2).close()
        return True
    except urllib.error.HTTPError:
        return True
    except Exception:
        return False


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def main():
    ap = argparse.ArgumentParser(description='テストのページをヘッドレス Chrome で実行する')
    ap.add_argument('page', help='tests/smoke.html など（プロジェクトからのパス）か URL')
    ap.add_argument('--base', default='http://localhost:8000/', help='開発用サーバの URL')
    ap.add_argument('--timeout', type=float, default=300, help='待つ時間（秒）')
    ap.add_argument('--all', action='store_true', help='成功した項目も表示する')
    ap.add_argument('--window', default='1400,1000', help='ウィンドウの大きさ')
    a = ap.parse_args()
    url = a.page if '://' in a.page else urllib.parse.urljoin(a.base, a.page.replace(os.sep, '/').lstrip('/'))

    server = None
    if not reachable(a.base):
        port = urllib.parse.urlparse(a.base).port or 80
        print(f'開発用サーバ（tools/serve.py {port}）を起動します')
        server = subprocess.Popen([sys.executable, os.path.join(ROOT, 'tools', 'serve.py'), str(port)],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            if reachable(a.base):
                break
            time.sleep(0.1)
        else:
            server.terminate()
            sys.exit('開発用サーバを起動できませんでした')

    prof = tempfile.mkdtemp(prefix='lw-run-')
    dport = free_port()
    chrome = None
    title, summary, fails, items = '', None, '', None
    try:
        chrome = subprocess.Popen([*chrome_cmd(find_chrome()), '--headless=new', '--no-first-run', '--no-default-browser-check',
                                   f'--user-data-dir={prof}', f'--window-size={a.window}', f'--remote-debugging-port={dport}',
                                   f'--remote-allow-origins=http://127.0.0.1:{dport}', *chrome_flags(), 'about:blank'],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        page = None
        for _ in range(100):
            try:
                tabs = json.load(urllib.request.urlopen(f'http://127.0.0.1:{dport}/json'))
                page = next(t for t in tabs if t['type'] == 'page')
                break
            except Exception:
                time.sleep(0.2)
        if page is None:
            sys.exit('Chrome を起動できませんでした（環境変数 CHROME で場所を指定できます）')
        ws = websocket.create_connection(page['webSocketDebuggerUrl'], timeout=60, suppress_origin=True)
        mid = [0]

        def call(method, **params):
            mid[0] += 1
            ws.send(json.dumps({'id': mid[0], 'method': method, 'params': params}))
            while True:
                m = json.loads(ws.recv())
                if m.get('id') == mid[0]:
                    return m.get('result', {})

        def js(expr):
            r = call('Runtime.evaluate', expression=expr, returnByValue=True)
            return None if 'exceptionDetails' in r else r.get('result', {}).get('value')

        call('Page.navigate', url=url)
        t0 = time.time()
        while time.time() - t0 < a.timeout:
            time.sleep(1)
            title = js('document.title') or ''
            if title.startswith(('PASS', 'FAIL')):
                break
        summary = js("document.getElementById('summary')?.textContent")
        fails = js("[...document.querySelectorAll('#log li.fail')].map(li => li.textContent).join('\\n')") or ''
        if a.all:
            items = js("[...document.querySelectorAll('#log li')].map(li => li.textContent).join('\\n')")
        ws.close()
    finally:
        if chrome:
            chrome.terminate()
            try:
                chrome.wait(10)
            except subprocess.TimeoutExpired:
                chrome.kill()
        if server:
            server.terminate()
        shutil.rmtree(prof, ignore_errors=True)

    if items:
        print(items)
    print('URL:', url)
    print('TITLE:', title[:2000] if title else '（時間内に終わりませんでした）')
    print('SUMMARY:', summary)
    if fails:
        print('FAILS:\n' + fails)
    ok = title.startswith('PASS') or (summary or '').startswith('ALL PASSED')
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
