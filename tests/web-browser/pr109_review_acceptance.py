#!/usr/bin/env python3
"""PR #109 review regression acceptance: modal focus ownership/restoration.

Runs the three Devin-Review scenarios against a throwaway server in real
Chromium. Unlike string-grep tests, every assertion here reads live DOM focus,
layout geometry, computed pointer-events/opacity and elementFromPoint.
"""
import argparse
import importlib.util
import json
import shutil
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('ovpass1', ROOT / 'tests/web-browser/overlays_pass1_acceptance.py')
M = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)

results = []


def note(msg):
    print(msg, flush=True)


def record(name, ok, detail):
    results.append({'name': name, 'ok': bool(ok), 'detail': detail})
    note(('PASS' if ok else 'FAIL') + ' ' + name + ' ' + json.dumps(detail, ensure_ascii=False))


def active(page):
    return page.evaluate('''() => {
      const a = document.activeElement;
      const r = a?.getBoundingClientRect();
      const cx = r ? r.left + r.width / 2 : 0;
      const cy = r ? r.top + r.height / 2 : 0;
      const hit = r ? document.elementFromPoint(cx, cy) : null;
      const dialogs = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')];
      const dlg = dialogs.find((d) => a && d.contains(a)) || dialogs.at(-1) || null;
      return {tag:a?.tagName||null, title:a?.title||'', aria:a?.getAttribute('aria-label')||'',
        text:(a?.innerText || a?.textContent || '').trim().slice(0,80),
        cls:String(a?.className||'').slice(0,140),
        inDialog:!!(dlg && a && dlg.contains(a)),
        dialogLabel:dlg?.getAttribute('aria-label')||'',
        rect:r?{x:r.x,y:r.y,w:r.width,h:r.height}:null,
        centerHit:!!(hit && (hit===a || a.contains(hit))),
        hitTag:hit?.tagName||null,
        hitIsAncestor:!!(hit && a && hit.contains(a)),
        pointer:getComputedStyle(a).pointerEvents,
        opacity:getComputedStyle(a).opacity,
        visibility:getComputedStyle(a).visibility,
        role:a?.getAttribute('role')||'', tabIndex:a?.tabIndex ?? -999,
        bodyText:document.body.innerText.slice(0,120)};
    }''')


def visible_actionable(st):
    if not st.get('rect') or st.get('tag') in (None, 'BODY', 'HTML'):
        return False
    try:
        opacity = float(st.get('opacity') or '0')
    except ValueError:
        opacity = 0
    controlish = st.get('tag') in ('BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A') or st.get('role') == 'button' or st.get('tabIndex', -1) >= 0
    return (controlish and st['rect']['w'] > 1 and st['rect']['h'] > 1 and st['centerHit']
            and st['pointer'] != 'none' and opacity > 0.05 and st['visibility'] == 'visible')


def create_chat(p, base, password, title):
    ctx = p.request.new_context(base_url=base)
    r = ctx.get('/csrf-token')
    token = r.json()['token']
    headers = {'content-type': 'application/json', 'x-csrf-token': token}
    r = ctx.post('/api/users/login', headers=headers, data={'handle': 'uitest', 'password': password})
    assert r.ok, f'login {r.status}'
    chars = ctx.get('/api/utopinn/characters', headers=headers).json()['items']
    char_dir = next(c['charDir'] for c in chars if c.get('readable') is not False)
    import urllib.parse
    r = ctx.put(
        f'/api/utopinn/characters/{urllib.parse.quote(char_dir, safe="")}/chats/{urllib.parse.quote(title, safe="")}',
        headers=headers,
        data={'header': {'chat_metadata': {'stage': 'chat'}}},
    )
    assert r.ok, f'create chat {r.status}: {r.text()[:300]}'
    ctx.dispose()
    return char_dir


def assert_tab_cycle(page, name, forward=6, backward=2):
    chain = [active(page)]
    for _ in range(forward):
        page.keyboard.press('Tab')
        chain.append(active(page))
    for _ in range(backward):
        page.keyboard.press('Shift+Tab')
        chain.append(active(page))
    record(name, all(x['inDialog'] for x in chain), chain)


def verify_settings_focus(page, shots, suffix, theme):
    M.set_theme(page, theme)
    page.locator('.dock-gear').click()
    page.wait_for_selector('[role="dialog"][aria-modal="true"][aria-label="全部设置"]', timeout=5000)
    st = active(page)
    record(f'settings initial focus inside dialog ({suffix}/{theme})', st['inDialog'], st)
    assert_tab_cycle(page, f'settings Tab/Shift+Tab stay inside dialog ({suffix}/{theme})')
    page.screenshot(path=str(shots / f'settings-focus-{suffix}-{theme}.png'))
    page.locator('[role="dialog"][aria-label="全部设置"] button[aria-label="关闭"]').first.click()
    page.wait_for_selector('[role="dialog"][aria-label="全部设置"]', state='detached', timeout=5000)
    st = active(page)
    record(f'settings close restores visible trigger ({suffix}/{theme})', visible_actionable(st) and st['title'] == '全部设置', st)


def verify_cmdk_close_button(page, shots, suffix, theme):
    M.set_theme(page, theme)
    trigger = page.locator('.brand-actions button[title="搜索 / 命令"]')
    if not trigger.count() or not trigger.first.is_visible():
        # Mobile/narrow fallback: open through whatever visible search command exists.
        alt = page.locator('button[title="搜索 / 命令"], button[aria-label="搜索 / 命令"]').first
        alt.click()
    else:
        trigger.first.click()
    page.wait_for_selector('[data-cmdk-root]', timeout=5000)
    btn = page.locator('[data-cmdk-root] button[aria-label="关闭"]').first
    count = page.locator('[data-cmdk-root] button[aria-label="关闭"]').count()
    detail = {'count': count}
    if count:
        box = btn.bounding_box()
        detail['rect'] = box
        detail['pointer'] = btn.evaluate('(el) => getComputedStyle(el).pointerEvents')
        detail['opacity'] = btn.evaluate('(el) => getComputedStyle(el).opacity')
        detail['centerHit'] = btn.evaluate('''(el) => {
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
            return !!hit && (hit === el || el.contains(hit));
        }''')
        detail['visible'] = btn.is_visible()
    record(f'cmdk exposes visible hittable close button ({suffix}/{theme})',
           count == 1 and detail.get('visible') and detail.get('centerHit') and detail.get('pointer') != 'none', detail)
    page.screenshot(path=str(shots / f'cmdk-close-{suffix}-{theme}.png'))
    if count:
        page.keyboard.press('Tab')
        tabst = active(page)
        record(f'cmdk close button is Tab reachable ({suffix}/{theme})', tabst['inDialog'] and tabst['aria'] == '关闭', tabst)
        btn.click()
        page.wait_for_selector('[data-cmdk-root]', state='detached', timeout=5000)
        st = active(page)
        record(f'cmdk close button closes and restores visible focus ({suffix}/{theme})', visible_actionable(st), st)
    else:
        # Keep the red baseline moving so later independent review checks still run.
        page.keyboard.press('Escape')
        page.wait_for_selector('[data-cmdk-root]', state='detached', timeout=5000)


def check_dialog_cycle(page, name, aria_label, tabs=4):
    st = active(page)
    record(f'{name} initial focus inside dialog', st['inDialog'] and st['dialogLabel'] == aria_label, st)
    chain = [st]
    for _ in range(tabs):
        page.keyboard.press('Tab')
        chain.append(active(page))
    page.keyboard.press('Shift+Tab')
    chain.append(active(page))
    record(f'{name} Tab/Shift+Tab stay inside dialog', all(x['inDialog'] for x in chain), chain)
    page.locator(f'[role="dialog"][aria-label="{aria_label}"] button[aria-label="关闭"]').first.click()
    page.wait_for_selector(f'[role="dialog"][aria-label="{aria_label}"]', state='detached', timeout=5000)
    st = active(page)
    record(f'{name} close restores a visible actionable control', visible_actionable(st), st)


def verify_desktop_modal_family(page):
    # The review point named all aria-modal product overlays, not only Settings.
    # Exercise one real UI path into each shared-hook consumer at desktop width.
    page.locator('.left-chrome button', has_text='选择卡面').first.click()
    page.wait_for_selector('[role="dialog"][aria-label="选张卡开新会话"]', timeout=5000)
    check_dialog_cycle(page, 'new-chat modal', '选张卡开新会话', tabs=3)

    page.locator('.left-chrome button', has_text='新建群聊').first.click()
    page.wait_for_selector('[role="dialog"][aria-label="新建群聊"]', timeout=5000)
    check_dialog_cycle(page, 'group modal', '新建群聊', tabs=4)

    page.locator('nav button[title="卡面大厅"]').first.click()
    page.wait_for_selector('button:has-text("导入")', timeout=8000)
    page.locator('button', has_text='导入').first.click()
    page.wait_for_selector('[role="dialog"][aria-label="导入资产"]', timeout=5000)
    check_dialog_cycle(page, 'import modal', '导入资产', tabs=3)

    edit = page.locator('button[title="详情 / 编辑"]').first
    edit.hover()
    edit.click()
    page.wait_for_selector('[role="dialog"][aria-modal="true"]', timeout=5000)
    label = page.locator('[role="dialog"][aria-modal="true"]').first.get_attribute('aria-label')
    check_dialog_cycle(page, 'character editor modal', label, tabs=4)


def verify_mobile_settings(page, shots, theme):
    M.set_theme(page, theme)
    if not page.locator('aside.mob-drawer[data-open]').count():
        page.locator('button[title="菜单"]').first.click()
        page.wait_for_selector('aside.mob-drawer[data-open]', timeout=5000)
    page.locator('aside.mob-drawer button[title="全部设置"]').click()
    page.wait_for_selector('[role="dialog"][aria-modal="true"][aria-label="全部设置"]', timeout=5000)
    st = active(page)
    record(f'mobile settings initial focus inside dialog ({theme})', st['inDialog'], st)
    assert_tab_cycle(page, f'mobile settings Tab/Shift+Tab stay inside dialog ({theme})', forward=5, backward=2)
    page.screenshot(path=str(shots / f'settings-focus-390-{theme}.png'))
    page.locator('[role="dialog"][aria-label="全部设置"] button[aria-label="关闭"]').first.click()
    page.wait_for_selector('[role="dialog"][aria-label="全部设置"]', state='detached', timeout=5000)
    st = active(page)
    record(f'mobile settings close falls back to a visible control ({theme})', visible_actionable(st), st)


def verify_800_chat_pick(page, shots, chat_title):
    page.set_viewport_size({'width': 800, 'height': 900})
    page.reload(wait_until='networkidle')
    page.wait_for_function('document.body.innerText.includes("Overlay Pass1 Test")', timeout=15000)
    if not page.locator('.left-chrome[data-open]').count():
        page.locator('.brand-pill-btn').first.click()
        page.wait_for_selector('.left-chrome[data-open]', timeout=5000)
        page.wait_for_timeout(350)
    page.locator('.brand-actions button[title="搜索 / 命令"]').click()
    page.wait_for_selector('[data-cmdk-root]', timeout=5000)
    page.locator('[data-cmdk-root] input').fill(chat_title)
    page.locator('[data-cmdk-root] button', has_text=chat_title).first.click()
    page.wait_for_selector('[data-cmdk-root]', state='detached', timeout=5000)
    page.wait_for_timeout(380)
    st = active(page)
    record('800px chat pick restores focus to a visible actionable control', visible_actionable(st), st)
    record('800px chat pick does not restore to hidden search button', st['title'] != '搜索 / 命令' or visible_actionable(st), st)
    page.screenshot(path=str(shots / 'cmdk-chat-pick-focus-800-dark.png'))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default='/home/haa/Utopinn-ui-state/screenshots/pr109-review-fix')
    ap.add_argument('--evidence', default='/home/haa/Utopinn-ui-state/evidence/pr109-review-fix')
    ap.add_argument('--tmp', default=None)
    ap.add_argument('--keep', action='store_true')
    args = ap.parse_args()
    shots = Path(args.out)
    evidence = Path(args.evidence)
    shots.mkdir(parents=True, exist_ok=True)
    evidence.mkdir(parents=True, exist_ok=True)
    tmp = Path(args.tmp) if args.tmp else Path(tempfile.mkdtemp(prefix='uto-pr109-review-fix-', dir='/tmp'))
    server = M.IsolatedServer(tmp)
    try:
        server.wait()
        with sync_playwright() as p:
            chat_title = 'PR109-review-chat'
            create_chat(p, server.base, server.password, chat_title)
            browser = p.chromium.launch(headless=True, **({'executable_path': M.CHROMIUM} if M.CHROMIUM else {}))
            try:
                dctx = browser.new_context(viewport={'width': 1440, 'height': 900})
                dpage = dctx.new_page()
                M.login(dpage, server.base, server.password)
                for theme in ('dark', 'light'):
                    verify_settings_focus(dpage, shots, '1440', theme)
                    verify_cmdk_close_button(dpage, shots, '1440', theme)
                verify_desktop_modal_family(dpage)
                verify_800_chat_pick(dpage, shots, chat_title)
                dctx.close()

                mctx = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
                mpage = mctx.new_page()
                M.login(mpage, server.base, server.password)
                for theme in ('dark', 'light'):
                    verify_mobile_settings(mpage, shots, theme)
                    # 390px command palette is opened from the drawer because the
                    # desktop brand action is not part of the mobile shell.
                    if not mpage.locator('aside.mob-drawer[data-open]').count():
                        mpage.locator('button[title="菜单"]').first.click()
                        mpage.wait_for_selector('aside.mob-drawer[data-open]', timeout=5000)
                    mpage.locator('aside.mob-drawer button[title="搜索 / 命令"]').click()
                    mpage.wait_for_selector('[data-cmdk-root]', timeout=5000)
                    btn_count = mpage.locator('[data-cmdk-root] button[aria-label="关闭"]').count()
                    detail = {'count': btn_count}
                    if btn_count:
                        btn = mpage.locator('[data-cmdk-root] button[aria-label="关闭"]').first
                        detail.update({
                            'visible': btn.is_visible(),
                            'rect': btn.bounding_box(),
                            'pointer': btn.evaluate('(el) => getComputedStyle(el).pointerEvents'),
                            'centerHit': btn.evaluate('''(el) => {
                                const r = el.getBoundingClientRect();
                                const hit = document.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
                                return !!hit && (hit === el || el.contains(hit));
                            }'''),
                        })
                        mpage.screenshot(path=str(shots / f'cmdk-close-390-{theme}.png'))
                        mpage.keyboard.press('Tab')
                        tabst = active(mpage)
                        record(f'mobile cmdk close button is Tab reachable ({theme})', tabst['inDialog'] and tabst['aria'] == '关闭', tabst)
                        btn.click()
                        mpage.wait_for_selector('[data-cmdk-root]', state='detached', timeout=5000)
                    else:
                        mpage.screenshot(path=str(shots / f'cmdk-close-390-{theme}.png'))
                        # Red-baseline cleanup: the missing button must not leave
                        # cmdk covering the next independent scenario.
                        mpage.keyboard.press('Escape')
                        mpage.wait_for_selector('[data-cmdk-root]', state='detached', timeout=5000)
                    st = active(mpage)
                    record(f'mobile cmdk close button visible and clickable ({theme})', btn_count == 1 and detail.get('visible') and detail.get('centerHit') and visible_actionable(st), {**detail, 'afterClose': st})
                mctx.close()
            finally:
                browser.close()
    finally:
        server.stop()
        out = evidence / 'review-fix-browser.json'
        out.write_text(json.dumps({'results': results, 'failed': sum(not x['ok'] for x in results)}, ensure_ascii=False, indent=2), encoding='utf8')
        note(f'WROTE {out}')
        if not args.keep and not args.tmp:
            shutil.rmtree(tmp, ignore_errors=True)
    raise SystemExit(1 if any(not x['ok'] for x in results) else 0)


if __name__ == '__main__':
    main()
