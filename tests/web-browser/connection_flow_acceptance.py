#!/usr/bin/env python3
"""Isolated browser acceptance for connection profile confirmation and short-viewport settings.

This harness starts a throwaway Utopinn server and a local OpenAI-compatible
model-list upstream. It never touches the repository data/ directory.
"""
import argparse
import base64
import hashlib
import http.server
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
SERVER = ROOT / 'apps' / 'server'
def chromium_executable():
    candidates = [
        os.environ.get('PLAYWRIGHT_CHROMIUM_EXECUTABLE'),
        str(Path.home() / '.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell'),
        shutil.which('chromium'),
        shutil.which('chromium-browser'),
        shutil.which('google-chrome'),
    ]
    return next((x for x in candidates if x and Path(x).exists()), None)


CHROMIUM = chromium_executable()
MODEL_COUNT = 60
PROFILE_NAME = 'Browser Probe Profile'


def note(msg):
    print(msg, flush=True)


def fail(msg):
    raise AssertionError(msg)


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]
    s.close()
    return port


class MockUpstream(http.server.ThreadingHTTPServer):
    def __init__(self):
        super().__init__(('127.0.0.1', 0), self.Handler)
        self.port = self.server_address[1]
        threading.Thread(target=self.serve_forever, daemon=True).start()

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.endswith('/models'):
                data = [{'id': f'probe-model-{i:02d}', 'object': 'model', 'owned_by': 'probe'} for i in range(1, MODEL_COUNT + 1)]
                body = json.dumps({'object': 'list', 'data': data}).encode()
                self.send_response(200)
                self.send_header('content-type', 'application/json')
                self.send_header('content-length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, *args):
            pass

    def close(self):
        self.shutdown()
        self.server_close()


def write_isolated_account(data_root, handle, password):
    storage = data_root / '_storage'
    storage.mkdir(parents=True, exist_ok=True)
    salt = base64.b64encode(secrets.token_bytes(16)).decode()
    digest = base64.b64encode(hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1, dklen=64)).decode()
    user = {
        'handle': handle,
        'name': 'Connection Test',
        'created': int(time.time() * 1000),
        'password': digest,
        'salt': salt,
        'admin': False,
        'enabled': True,
    }
    key = f'user:{handle}'
    name = hashlib.sha256(key.encode()).hexdigest()
    (storage / name).write_text(json.dumps({'key': key, 'value': user}, separators=(',', ':')), encoding='utf8')


def prepare_config(tmp):
    src = SERVER / 'default' / 'config.yaml'
    cfg = src.read_text(encoding='utf8')
    cfg = re.sub(r'^enableUserAccounts:\s*false\s*$', 'enableUserAccounts: true', cfg, flags=re.M)
    cfg = re.sub(r'^whitelistMode:\s*true\s*$', 'whitelistMode: false', cfg, flags=re.M)
    path = tmp / 'config.yaml'
    path.write_text(cfg, encoding='utf8')
    return path


def wait_http(url, timeout=25):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1) as r:
                if r.status < 500:
                    return True
        except Exception:
            pass
        time.sleep(0.25)
    return False


class IsolatedServer:
    def __init__(self, tmp):
        self.tmp = Path(tmp)
        self.data = self.tmp / 'data'
        self.data.mkdir()
        self.password = secrets.token_urlsafe(18)
        write_isolated_account(self.data, 'conntest', self.password)
        self.port = free_port()
        self.base = f'http://127.0.0.1:{self.port}'
        self.log_path = self.tmp / 'server.log'
        cfg = prepare_config(self.tmp)
        node = '/home/haa/.local/bin/node' if Path('/home/haa/.local/bin/node').exists() else shutil.which('node')
        self.log = self.log_path.open('w')
        env = dict(os.environ, LUKER_SKIP_WEBPACK='1')
        self.proc = subprocess.Popen(
            [node, 'server.js', '--dataRoot', str(self.data), '--port', str(self.port), '--configPath', str(cfg)],
            cwd=str(SERVER), stdout=self.log, stderr=subprocess.STDOUT, env=env,
        )

    def wait(self):
        if not wait_http(self.base + '/csrf-token'):
            tail = self.log_path.read_text(errors='replace')[-2000:] if self.log_path.exists() else ''
            fail('isolated server did not become ready\n' + tail)
        text = self.log_path.read_text(errors='replace')
        if f'Using data root: {self.data}' not in text:
            fail('isolated server log does not prove the expected data root')
        if 'already in use' in text:
            fail('isolated server user storage reported duplicate keys')
        note(f'SERVER_READY port={self.port} dataRoot={self.data}')

    def stop(self):
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)
        self.log.close()


def click_first(page, selectors, timeout=1200):
    for sel in selectors:
        loc = page.locator(sel).first
        try:
            if loc.count() and loc.is_visible(timeout=timeout):
                loc.click(timeout=timeout + 1000)
                return sel
        except Exception:
            pass
    fail('none of these selectors were clickable: ' + ', '.join(selectors))


def login(page, base, password):
    page.goto(base + '/', wait_until='networkidle')
    page.locator('input[autocomplete="username"]').fill('conntest')
    page.locator('input[autocomplete="current-password"]').fill(password)
    page.locator('form button[type="submit"]').click()
    page.wait_for_load_state('networkidle')
    page.wait_for_function('document.body.innerText.includes("Connection Test")', timeout=15000)


def open_settings(page, mobile):
    if mobile:
        click_first(page, ['button[title="菜单"]', 'button[title="Menu"]', 'button:has-text("选择会话")'])
        page.wait_for_timeout(300)
        click_first(page, ['aside button[title="全部设置"]', 'button[title="全部设置"]', 'aside button[title="All Settings"]', 'button[title="All Settings"]'])
    else:
        click_first(page, ['.dock-gear', 'button[title="全部设置"]', 'button[title="All Settings"]'])
    page.wait_for_selector('button:has-text("新增配置"), button:has-text("Add profile")', timeout=8000)


def edit_profile(page):
    row = page.locator('.inset-row').filter(has_text=PROFILE_NAME).first
    row.locator('button[title="编辑"], button[title="Edit"]').first.click()
    page.wait_for_selector('[data-profile-save]', timeout=6000)


def checked_state(page):
    return page.evaluate('''() => [...document.querySelectorAll('[data-model-list] button')]
      .filter(b => /probe-model-[0-9][0-9]/.test(b.innerText))
      .map(b => ({id:b.innerText.trim(), checked:!!b.querySelector('svg')}))''')


def editor_metrics(page):
    return page.evaluate('''() => {
      const btn = document.querySelector('[data-profile-save]');
      if (!btn) return {error:'missing save button'};
      const r = btn.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      const list = document.querySelector('[data-model-list]');
      const lr = list?.getBoundingClientRect();
      const root0 = btn.parentElement?.parentElement;
      const fields = root0?.firstElementChild;
      const fr = fields?.getBoundingClientRect();
      const rows = [...document.querySelectorAll('[data-model-list] button')].map(el => {
        const q = el.getBoundingClientRect();
        const visibleTop = Math.max(q.top, lr?.top ?? q.top, fr?.top ?? q.top);
        const visibleBottom = Math.min(q.bottom, lr?.bottom ?? q.bottom, fr?.bottom ?? q.bottom);
        return {text:el.innerText.trim(), y:q.y, bottom:q.bottom,
          overlap:visibleBottom > visibleTop && !(visibleBottom <= r.top || visibleTop >= r.bottom)};
      });
      const root = root0;
      const scroller = root?.parentElement;
      return {
        viewport:{w:innerWidth,h:innerHeight}, rows:rows.length,
        save:{y:r.y,bottom:r.bottom,h:r.height,
          fullyVisible:r.top >= 0 && r.bottom <= innerHeight,
          hit:hit && (hit === btn || btn.contains(hit)) ? 'self' : (hit?.innerText || hit?.tagName || null)},
        list:lr ? {y:lr.y,bottom:lr.bottom,h:lr.height} : null,
        fields:fr ? {y:fr.y,bottom:fr.bottom,h:fr.height,endsBeforeSave:fr.bottom <= r.top + 1,scrollTop:fields.scrollTop,scrollHeight:fields.scrollHeight,clientHeight:fields.clientHeight} : null,
        overlaps:rows.filter(x => x.overlap).slice(0,5),
        scroller:scroller ? {cls:String(scroller.className), clientHeight:scroller.clientHeight, scrollHeight:scroller.scrollHeight, scrollTop:scroller.scrollTop} : null
      };
    }''')


def assert_editor_metrics(page, label, expected_rows=MODEL_COUNT):
    m = editor_metrics(page)
    note(f'{label}_EDITOR_METRICS ' + json.dumps(m, ensure_ascii=False, sort_keys=True))
    if m.get('rows') != expected_rows:
        fail(f'{label}: expected {expected_rows} model rows, got {m.get("rows")}')
    if not m['save']['fullyVisible'] or m['save']['hit'] != 'self':
        fail(f'{label}: confirm-save button is not fully visible/hittable')
    if not (m.get('fields') or {}).get('endsBeforeSave') or m['overlaps']:
        fail(f'{label}: confirm-save footer overlaps visible model rows: fields={m.get("fields")} rows={m["overlaps"]}')
    return m


def refetch_models(page):
    click_first(page, ['button:has-text("测试连接")', 'button:has-text("Test connection")'])
    page.wait_for_selector('[data-model-list] button:has-text("probe-model-01")', timeout=12000)
    page.locator('[data-model-list] button:has-text("probe-model-01")').first.scroll_into_view_if_needed()

def create_profile(page, mock_base):
    click_first(page, ['button:has-text("新增配置")', 'button:has-text("Add profile")'])
    page.wait_for_selector('[data-profile-save]', timeout=6000)
    page.locator('.inset-group input').first.fill(PROFILE_NAME)
    page.locator('input[placeholder="https://api.example.com/v1"]').fill(mock_base)
    page.locator('input[type="password"]').first.fill('probe-key')
    click_first(page, ['button:has-text("测试连接")', 'button:has-text("Test connection")'])
    page.wait_for_selector('[data-model-list] button:has-text("probe-model-01")', timeout=12000)
    page.locator('[data-model-list] button:has-text("probe-model-01")').first.scroll_into_view_if_needed()


def choose_and_save(page, ids):
    for mid in ids:
        page.locator(f'[data-model-list] button:has-text("{mid}")').first.click()
    assert_editor_metrics(page, 'SAVE_BEFORE_CLICK')
    page.locator('[data-profile-save]').click()
    page.wait_for_selector('.inset-row button[title="编辑"], .inset-row button[title="Edit"]', timeout=8000)


def verify_checked(page, expected, label):
    got = sorted(x['id'] for x in checked_state(page) if x['checked'])
    want = sorted(expected)
    note(f'{label}_CHECKED ' + json.dumps(got))
    if got != want:
        fail(f'{label}: checked mismatch got={got} want={want}')


def chat_metrics(page):
    return page.evaluate('''() => {
      const group = document.querySelector('.inset-group');
      if (!group) return {error:'no inset-group'};
      const rows = [...group.querySelectorAll('.inset-row')];
      const last = rows[rows.length - 1];
      const r = last.getBoundingClientRect();
      const sc = group.parentElement;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {viewport:{w:innerWidth,h:innerHeight}, text:last.innerText,
        last:{y:r.y,bottom:r.bottom,h:r.height,fullyVisible:r.top>=0&&r.bottom<=innerHeight,
          hit:hit&&(hit===last||last.contains(hit))?'self':(hit?.innerText||hit?.tagName||null)},
        scroller:{clientHeight:sc.clientHeight,scrollHeight:sc.scrollHeight,scrollTop:sc.scrollTop,cls:String(sc.className)},
        group:{clientHeight:group.clientHeight,scrollHeight:group.scrollHeight}};
    }''')


def verify_chat_controls(page, label):
    click_first(page, ['button:has-text("聊天与消息")', 'button:has-text("Chat & Messages")'])
    page.wait_for_timeout(300)
    before = chat_metrics(page)
    hit_before = before.get('last', {}).get('hit') == 'self' and before.get('last', {}).get('fullyVisible')
    if not hit_before:
        page.evaluate('''() => { const g=document.querySelector('.inset-group'); if (g?.parentElement) g.parentElement.scrollTop=999999; }''')
        page.wait_for_timeout(150)
    after = chat_metrics(page)
    note(f'{label}_CHAT_BEFORE ' + json.dumps(before, ensure_ascii=False, sort_keys=True))
    note(f'{label}_CHAT_AFTER_SCROLL ' + json.dumps(after, ensure_ascii=False, sort_keys=True))
    if hit_before:
        final = before
    else:
        final = after
        if final['scroller']['scrollTop'] <= 0 or final['scroller']['scrollHeight'] <= final['scroller']['clientHeight']:
            fail(f'{label}: chat settings container cannot scroll')
    if final['last']['hit'] != 'self' or not final['last']['fullyVisible']:
        fail(f'{label}: final chat control is not visible/hittable')
    rows = page.locator('.inset-group .inset-row')
    row = rows.filter(has_text='删除前确认').first
    if row.count() == 0:
        row = rows.filter(has_text='Confirm before deleting').first
    sw = row.locator('.sh-switch').first
    before_state = sw.get_attribute('data-checked')
    sw.click()
    page.wait_for_timeout(100)
    after_state = sw.get_attribute('data-checked')
    if before_state == after_state:
        fail(f'{label}: final chat control was visible but not operable')
    note(f'{label}_CHAT_TOGGLE state {before_state!r}->{after_state!r}')


def verify_empty_and_failure(page, mock_base, outdir):
    if page.locator('[data-profile-save]').count():
        page.locator('button[title="取消"]').first.click()
        page.wait_for_selector('.inset-row button[title="编辑"], .inset-row button[title="Edit"]', timeout=5000)
    # A fresh editor must expose a non-silent empty model state before probing.
    click_first(page, ['button:has-text("新增配置")', 'button:has-text("Add profile")'])
    page.wait_for_selector('[data-model-empty]', timeout=5000)
    page.locator('.inset-group input').first.fill('Broken Probe Profile')
    page.locator('input[placeholder="https://api.example.com/v1"]').fill('http://127.0.0.1:9/v1')
    page.locator('input[type="password"]').first.fill('probe-key')
    click_first(page, ['button:has-text("测试连接")', 'button:has-text("Test connection")'])
    page.wait_for_function('document.body.innerText.includes("✗")', timeout=12000)
    if not page.locator('[data-model-empty]').is_visible():
        fail('empty model state disappeared after failed probe')
    note('EMPTY_STATE_PROBE_FAILURE visible=1')
    page.locator('button[title="取消"]').first.click()
    page.wait_for_selector('.inset-row button[title="编辑"], .inset-row button[title="Edit"]', timeout=5000)

    # Force the same-origin profile PUT to fail and require an in-editor alert.
    edit_profile(page)
    def force_fail(route):
        if route.request.method == 'PUT':
            route.fulfill(status=500, content_type='application/json', body=json.dumps({'error': 'forced browser acceptance failure'}))
        else:
            route.continue_()
    page.route('**/api/utopinn/connection/profiles/*', force_fail)
    page.locator('[data-profile-save]').click()
    page.wait_for_selector('[data-profile-save-error]', timeout=5000)
    err = page.locator('[data-profile-save-error]').inner_text()
    note('SAVE_FAILURE_INLINE ' + err.replace('\n', ' ')[:240])
    if not err.strip():
        fail('inline save failure alert is empty')
    page.unroute('**/api/utopinn/connection/profiles/*', force_fail)
    page.screenshot(path=str(outdir / 'save-failure-inline.png'))
    page.locator('button[title="取消"]').first.click()
    page.wait_for_selector('.inset-row button[title="编辑"], .inset-row button[title="Edit"]', timeout=5000)


def run_browser(server, mock, outdir, layout_only=False):
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, **({'executable_path': CHROMIUM} if CHROMIUM else {}))
        viewports = [
            ('desktop', 1280, 720, False),
            ('portrait', 390, 844, True),
            ('landscape', 568, 320, True),
        ]
        if layout_only:
            viewports = [('landscape', 568, 320, True)]
        for label, width, height, mobile in viewports:
            ctx = browser.new_context(viewport={'width': width, 'height': height}, is_mobile=mobile, has_touch=mobile)
            page = ctx.new_page()
            login(page, server.base, server.password)
            open_settings(page, mobile)
            if layout_only:
                verify_chat_controls(page, label)
                page.screenshot(path=str(outdir / f'{label}-chat-layout.png'), full_page=False)
                ctx.close()
                continue

            if label == 'desktop':
                create_profile(page, f'http://127.0.0.1:{mock.port}/v1')
                assert_editor_metrics(page, label)
                page.screenshot(path=str(outdir / 'desktop-connection-editor.png'), full_page=False)
                choose_and_save(page, ['probe-model-01', 'probe-model-50'])
                edit_profile(page)
                verify_checked(page, ['probe-model-01', 'probe-model-50'], label + '_REOPEN')
                page.reload(wait_until='networkidle')
                open_settings(page, mobile)
                edit_profile(page)
                verify_checked(page, ['probe-model-01', 'probe-model-50'], label + '_AFTER_RELOAD')
                verify_empty_and_failure(page, f'http://127.0.0.1:{mock.port}/v1', outdir)
                edit_profile(page)
                assert_editor_metrics(page, label + '_FINAL', expected_rows=2)
            elif label == 'portrait':
                edit_profile(page)
                refetch_models(page)
                assert_editor_metrics(page, label)
                page.screenshot(path=str(outdir / 'portrait-connection-editor.png'), full_page=False)
                choose_and_save(page, ['probe-model-03'])
                edit_profile(page)
                verify_checked(page, ['probe-model-01', 'probe-model-03', 'probe-model-50'], label + '_REOPEN')
            else:
                edit_profile(page)
                refetch_models(page)
                assert_editor_metrics(page, label)
                page.screenshot(path=str(outdir / 'landscape-connection-editor.png'), full_page=False)
                page.locator('button[title="取消"]').first.click()
                page.wait_for_selector('.inset-row button[title="编辑"], .inset-row button[title="Edit"]', timeout=5000)
            verify_chat_controls(page, label)
            page.screenshot(path=str(outdir / f'{label}-settings-final.png'), full_page=False)
            note(f'{label}_PASS viewport={width}x{height}')
            ctx.close()
        browser.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default='.deliverables/connection-confirm/browser-acceptance')
    ap.add_argument('--layout-only', action='store_true')
    ap.add_argument('--skip-build', action='store_true', help='use the existing apps/web/dist output')
    args = ap.parse_args()
    outdir = (ROOT / args.out).resolve() if not os.path.isabs(args.out) else Path(args.out)
    outdir.mkdir(parents=True, exist_ok=True)
    if not args.skip_build:
        with (outdir / 'web-build.log').open('w') as build_log:
            subprocess.run(['pnpm', '--filter', '@utopinn/web', 'build'], cwd=ROOT, stdout=build_log, stderr=subprocess.STDOUT, check=True)
        note('WEB_BUILD_PASS log=' + str(outdir / 'web-build.log'))
    tmp = Path(tempfile.mkdtemp(prefix='uto-conn-accept-', dir='/tmp'))
    mock = MockUpstream()
    server = IsolatedServer(tmp)
    try:
        server.wait()
        run_browser(server, mock, outdir, layout_only=args.layout_only)
        note('ACCEPTANCE_PASS mode=' + ('layout-only' if args.layout_only else 'full'))
    finally:
        server.stop()
        mock.close()
    note('ARTIFACTS ' + str(outdir))


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        note('ACCEPTANCE_FAIL ' + repr(e))
        sys.exit(1)
