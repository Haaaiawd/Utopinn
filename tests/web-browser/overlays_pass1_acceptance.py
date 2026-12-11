#!/usr/bin/env python3
"""Isolated browser acceptance for the raw-UI pass-1 slice (B09/B10/B15 + control sweep).

Boots a throwaway Utopinn server (dataRoot under --tmp, never the repo data/)
and drives real Chromium. Verifies:
  - Cmdk: Escape closes the layer and focus returns to the triggering control;
    a consecutive Escape on mobile must not also close the layer beneath.
  - Group modal: the cancel button renders real localized copy (zh 取消 / en
    Cancel) — not the missing key ov.char.cancel — and actually closes.
  - Mobile settings: the horizontally scrolling tab row shows a non-blocking
    edge cue, and "账户与同步" is reachable by scrolling.
  - ST migration tab: the read-only declaration and the back-to-files action
    are reachable before any scan.
  - 390px and 1440px screenshots, dark + light, no horizontal overflow.

Run:  python3 tests/web-browser/overlays_pass1_acceptance.py --out <shotdir>
"""
import argparse
import base64
import hashlib
import json
import os
import re
import secrets
import shutil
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
        *sorted(str(p) for p in (Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell')),
        *sorted(str(p) for p in (Path.home() / '.cache/ms-playwright').glob('chromium-*/chrome-linux/chrome')),
        shutil.which('chromium'),
        shutil.which('chromium-browser'),
        shutil.which('google-chrome'),
    ]
    return next((x for x in candidates if x and Path(x).exists()), None)


CHROMIUM = chromium_executable()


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


def write_isolated_account(data_root, handle, password):
    storage = data_root / '_storage'
    storage.mkdir(parents=True, exist_ok=True)
    salt = base64.b64encode(secrets.token_bytes(16)).decode()
    digest = base64.b64encode(hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1, dklen=64)).decode()
    user = {
        'handle': handle,
        'name': 'Overlay Pass1 Test',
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


def wait_http(url, timeout=30):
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
        write_isolated_account(self.data, 'uitest', self.password)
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


def login(page, base, password):
    page.goto(base + '/', wait_until='networkidle')
    page.locator('input[autocomplete="username"]').fill('uitest')
    page.locator('input[autocomplete="current-password"]').fill(password)
    page.locator('form button[type="submit"]').click()
    page.wait_for_load_state('networkidle')
    page.wait_for_function('document.body.innerText.includes("Overlay Pass1 Test")', timeout=15000)


def no_x_overflow(page, width):
    overflow = page.evaluate(
        'Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0)'
    )
    if overflow > width:
        fail(f'horizontal overflow: scrollWidth={overflow} > viewport={width}')
    note(f'NO_OVERFLOW scrollWidth={overflow} viewport={width}')


def hit_test(page, loc, what):
    """The element at the button's center must be the button itself (not a
    blocking overlay)."""
    handle = loc.element_handle()
    ok = page.evaluate(
        '''(el) => {
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return !!hit && (hit === el || el.contains(hit) || hit.contains(el));
        }''', handle)
    if not ok:
        fail(f'{what}: not hittable (something overlays its center)')
    note(f'HIT_OK {what}')


def set_theme(page, theme):
    page.evaluate(
        '''(t) => { document.documentElement.dataset.theme = t;
           try { localStorage.setItem('utopinn.theme', t); } catch (e) {} }''', theme)


def ensure_sidebar_open(page):
    page.wait_for_selector('.left-chrome', timeout=10000)
    if not page.locator('.left-chrome[data-open]').count():
        page.locator('.brand-pill-btn').first.click()
        page.wait_for_selector('.left-chrome[data-open]', timeout=5000)


# --------------------------------------------------------------------------
# Desktop 1440 — cmdk Escape/focus, group cancel zh+en, ST tab, no-overflow.
# --------------------------------------------------------------------------

def verify_desktop(page, outdir):
    ensure_sidebar_open(page)
    no_x_overflow(page, 1440)

    # --- B09: cmdk Escape + focus restore -------------------------------
    trigger = page.locator('.brand-actions button[title="搜索 / 命令"]')
    if not trigger.count():
        fail('desktop cmdk trigger (搜索 / 命令) not found in brand actions')
    trigger.click()
    page.wait_for_selector('[data-cmdk-root]', timeout=5000)
    dlg = page.locator('[data-cmdk-root]')
    if dlg.get_attribute('role') != 'dialog' or dlg.get_attribute('aria-modal') != 'true':
        fail('cmdk surface is missing dialog semantics')
    if not page.evaluate('!!document.activeElement && document.activeElement.tagName === "INPUT" && !!document.activeElement.closest("[data-cmdk-root]")'):
        fail('cmdk search input did not receive autofocus')
    page.screenshot(path=str(outdir / 'cmdk-escape-1440-dark.png'))
    page.keyboard.press('Escape')
    page.wait_for_selector('[data-cmdk-root]', state='detached', timeout=5000)
    active = page.evaluate('document.activeElement ? (document.activeElement.title || document.activeElement.getAttribute("aria-label") || document.activeElement.tagName) : null')
    if active != '搜索 / 命令':
        fail(f'focus did not return to the cmdk trigger; activeElement={active!r}')
    note('B09_DESKTOP_ESCAPE_CLOSE focus_returned_to=搜索 / 命令')

    # --- B09: group modal cancel (zh) -----------------------------------
    page.locator('button:has-text("新建群聊")').first.click()
    page.wait_for_selector('div[role="dialog"][aria-modal="true"]', timeout=5000)
    if page.locator('button:has-text("ov.char.cancel")').count():
        fail('group modal still renders the missing key ov.char.cancel')
    cancel = page.locator('div[role="dialog"] button:has-text("取消")')
    if not cancel.count():
        fail('zh group modal cancel button missing')
    hit_test(page, cancel.first, 'group-cancel-zh')
    cancel.first.click()
    page.wait_for_timeout(250)
    if page.locator('div[role="dialog"] button:has-text("建群")').count():
        fail('group modal did not close on cancel')
    note('B09_GROUP_CANCEL_ZH ok')

    # --- B15: ST migration tab (dark) -----------------------------------
    page.locator('nav button[title="卡面大厅"]').first.click()
    page.wait_for_selector('button:has-text("导入")', timeout=8000)
    page.locator('button', has_text='导入').first.click()
    page.wait_for_selector('div[role="dialog"][aria-modal="true"]', timeout=5000)
    page.locator('div[role="dialog"] button:has-text("SillyTavern 迁移")').click()
    page.wait_for_selector('text=扫描结果只读', timeout=5000)
    if not page.locator('text=逐项导入仍需文件本体').count():
        fail('ST tab does not explain that per-item import needs the files')
    back = page.locator('div[role="dialog"] button:has-text("返回文件导入页")')
    hit_test(page, back, 'st-back-to-files')
    page.screenshot(path=str(outdir / 'import-st-scan-1440-dark.png'))
    back.click()
    page.wait_for_selector('text=拖入 PNG / JSON / CHARX', timeout=5000)
    note('B15_ST_READONLY_1440_DARK ok')
    # same page, light theme
    set_theme(page, 'light')
    page.locator('div[role="dialog"] button:has-text("SillyTavern 迁移")').click()
    page.wait_for_selector('text=扫描结果只读', timeout=5000)
    page.screenshot(path=str(outdir / 'import-st-scan-1440-light.png'))
    set_theme(page, 'dark')
    page.locator('div[role="dialog"] button[aria-label="关闭"], div[role="dialog"] button[aria-label="Close"]').first.click()
    note('B15_ST_READONLY_1440_LIGHT shot')

    # --- B09: group modal cancel (en) -----------------------------------
    page.evaluate('localStorage.setItem("utopinn.locale","en")')
    page.reload(wait_until='networkidle')
    page.wait_for_function('document.body.innerText.includes("Overlay Pass1 Test")', timeout=15000)
    ensure_sidebar_open(page)
    page.locator('button:has-text("New group")').first.click()
    page.wait_for_selector('div[role="dialog"][aria-modal="true"]', timeout=5000)
    if page.locator('button:has-text("ov.char.cancel")').count():
        fail('en group modal still renders the missing key ov.char.cancel')
    cancel_en = page.locator('div[role="dialog"] button:has-text("Cancel")')
    if not cancel_en.count():
        fail('en group modal cancel button missing')
    cancel_en.first.click()
    page.evaluate('localStorage.setItem("utopinn.locale","zh-CN")')
    note('B09_GROUP_CANCEL_EN ok')
    note('DESKTOP_PASS viewport=1440x900')


# --------------------------------------------------------------------------
# Mobile 390 — stacked Escape, group cancel, settings tab cue, ST tab, shots.
# --------------------------------------------------------------------------

def open_drawer(page):
    if page.locator('aside.mob-drawer[data-open]').count():
        return  # 抽屉仍开着(开模态不收屉)——直接复用
    page.locator('button[title="菜单"]').first.click()
    page.wait_for_selector('aside.mob-drawer[data-open]', timeout=5000)


def verify_mobile(page, outdir):
    page.wait_for_selector('.mobile-shell', timeout=10000)
    no_x_overflow(page, 390)

    # sheet open → drawer → cmdk : stacked Escape must only peel the top.
    page.locator('button:has-text("面板")').first.click()
    page.wait_for_function('document.querySelector(".vaul-sheet")?.dataset.snap !== "closed"', timeout=5000)
    snap0 = page.evaluate('document.querySelector(".vaul-sheet").dataset.snap')
    open_drawer(page)
    page.locator('aside.mob-drawer button[title="搜索 / 命令"]').click()
    page.wait_for_selector('[data-cmdk-root]', timeout=5000)
    page.screenshot(path=str(outdir / 'cmdk-390-dark.png'))
    page.keyboard.press('Escape')
    page.wait_for_selector('[data-cmdk-root]', state='detached', timeout=5000)
    snap1 = page.evaluate('document.querySelector(".vaul-sheet")?.dataset.snap ?? "closed"')
    if snap1 == 'closed':
        fail(f'one Escape closed the sheet beneath the cmdk too (snap {snap0!r} -> closed)')
    # 归还目标:sheet 在活动态重获时 B07 焦点钩会把焦点收进 sheet(合理 —
    # 那是此刻的最上层);退到菜单钮同样可接受;唯独不得落进已收屉(inert/
    # aria-hidden)或已卸载的 cmdk。
    active = page.evaluate('''() => {
        const el = document.activeElement;
        if (!el || el === document.body) return {kind:'body'};
        return {kind:'el', tag:el.tagName,
                title:el.title || el.getAttribute('aria-label') || '',
                inInert:!!el.closest('[inert]'),
                inDrawer:!!el.closest('.mob-drawer'),
                inSheet:!!el.closest('.vaul-sheet'),
                inCmdk:!!el.closest('[data-cmdk-root]')};
    }''')
    if active.get('inInert') or active.get('inDrawer') or active.get('inCmdk'):
        fail(f'focus fell back into a closed/detached layer: {active}')
    if not (active.get('inSheet') or active.get('title') == '菜单'):
        fail(f'focus landed nowhere sensible after cmdk close: {active}')
    note(f'B09_MOBILE_STACKED_ESCAPE snap={snap0}->{snap1} focus={json.dumps(active, ensure_ascii=False)}')
    page.keyboard.press('Escape')
    page.wait_for_function('document.querySelector(".vaul-sheet")?.dataset.snap === "closed"', timeout=5000)
    note('B09_SECOND_ESCAPE_CLOSES_SHEET ok')

    # group modal at 390: cancel copy + footer hittable.
    open_drawer(page)
    page.locator('aside.mob-drawer button:has-text("新建群聊")').first.click()
    page.wait_for_selector('div[role="dialog"][aria-modal="true"]', timeout=5000)
    cancel = page.locator('div[role="dialog"] button:has-text("取消")')
    if not cancel.count() or page.locator('button:has-text("ov.char.cancel")').count():
        fail('390 group modal cancel is missing or leaks ov.char.cancel')
    hit_test(page, cancel.first, 'group-cancel-390')
    page.screenshot(path=str(outdir / 'group-cancel-390-dark.png'))
    cancel.first.click()
    page.wait_for_timeout(250)
    note('B09_GROUP_CANCEL_390 ok')

    # --- B10: settings tab row cue --------------------------------------
    open_drawer(page)
    page.locator('aside.mob-drawer button[title="全部设置"]').click()
    page.wait_for_selector('div[role="dialog"] .no-scrollbar', timeout=5000)
    row = page.locator('div[role="dialog"] .no-scrollbar')
    cue = page.evaluate(
        '''() => {
            const row = document.querySelector('div[role="dialog"] .no-scrollbar');
            if (!row) return { error: 'no tab row' };
            const cues = [...row.parentElement.querySelectorAll('[aria-hidden="true"]')];
            const chevron = cues.find((el) => el.querySelector('svg'));
            return {
                scrollWidth: row.scrollWidth, clientWidth: row.clientWidth,
                cueCount: cues.length, hasChevron: !!chevron,
                chevronPointer: chevron ? getComputedStyle(chevron).pointerEvents : null,
                tabs: [...row.querySelectorAll('button')].map((b) => b.textContent.trim()),
            };
        }''')
    note('B10_TABROW ' + json.dumps(cue, ensure_ascii=False))
    if cue.get('error') or cue['scrollWidth'] <= cue['clientWidth']:
        fail('390 tab row is not actually overflowing — cue premise broken')
    if not cue['hasChevron'] or cue['chevronPointer'] != 'none':
        fail('right-edge cue missing or blocking (pointer-events must be none)')
    if '账户与同步' not in cue['tabs']:
        fail('account tab missing from the scroll row')
    # scroll right to the tail and activate the last tab
    page.evaluate("document.querySelector('div[role=\"dialog\"] .no-scrollbar').scrollLeft = 9999")
    page.wait_for_timeout(200)
    acc = page.locator('div[role="dialog"] .no-scrollbar button:has-text("账户与同步")')
    hit_test(page, acc, 'settings-account-tab')
    acc.click()
    page.wait_for_selector('text=Handle', timeout=5000)
    cue2 = page.evaluate(
        '''() => {
            const row = document.querySelector('div[role="dialog"] .no-scrollbar');
            const cues = [...row.parentElement.querySelectorAll('[aria-hidden="true"]')];
            return { scrollLeft: row.scrollLeft, cueCount: cues.length,
                     hasChevron: !!cues.find((el) => el.querySelector('svg')) };
        }''')
    note('B10_TABROW_AFTER ' + json.dumps(cue2))
    if cue2['scrollLeft'] <= 0:
        fail('tab row did not scroll')
    page.screenshot(path=str(outdir / 'settings-tabs-390-dark.png'))
    note('B10_SETTINGS_TABS_390 ok')
    page.locator('div[role="dialog"] button[aria-label="关闭"]').first.click()
    page.wait_for_timeout(250)

    # bottom bar / header controls still hittable at 390
    pill = page.locator('button:has-text("面板")').first
    hit_test(page, pill, 'mob-panel-pill')

    # --- B15 at 390, light theme ----------------------------------------
    set_theme(page, 'light')
    open_drawer(page)
    page.locator('aside.mob-drawer button:has-text("资产工坊")').first.click()
    page.wait_for_selector('button:has-text("导入")', timeout=8000)
    page.locator('button', has_text='导入').first.click()
    page.wait_for_selector('div[role="dialog"][aria-modal="true"]', timeout=5000)
    page.locator('div[role="dialog"] button:has-text("SillyTavern 迁移")').click()
    page.wait_for_selector('text=扫描结果只读', timeout=5000)
    page.screenshot(path=str(outdir / 'import-st-scan-390-light.png'))
    back = page.locator('div[role="dialog"] button:has-text("返回文件导入页")')
    hit_test(page, back, 'st-back-to-files-390')
    back.click()
    page.wait_for_selector('text=拖入 PNG / JSON / CHARX', timeout=5000)
    note('B15_ST_READONLY_390_LIGHT ok')
    no_x_overflow(page, 390)
    note('MOBILE_PASS viewport=390x844')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default='/home/haa/Utopinn-ui-state/screenshots')
    ap.add_argument('--tmp', default=None, help='scratch dir (must be on a fast fs, e.g. /tmp)')
    ap.add_argument('--keep', action='store_true')
    args = ap.parse_args()
    outdir = Path(args.out)
    outdir.mkdir(parents=True, exist_ok=True)
    tmp = Path(args.tmp) if args.tmp else Path(tempfile.mkdtemp(prefix='uto-ovpass1-', dir='/tmp'))
    server = IsolatedServer(tmp)
    try:
        server.wait()
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, **({'executable_path': CHROMIUM} if CHROMIUM else {}))
            try:
                dctx = browser.new_context(viewport={'width': 1440, 'height': 900})
                dpage = dctx.new_page()
                login(dpage, server.base, server.password)
                verify_desktop(dpage, outdir)
                dctx.close()

                mctx = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
                mpage = mctx.new_page()
                login(mpage, server.base, server.password)
                verify_mobile(mpage, outdir)
                mctx.close()
            finally:
                browser.close()
        note('ALL_PASS overlays-pass1')
    finally:
        server.stop()
        if not args.keep and not args.tmp:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()
