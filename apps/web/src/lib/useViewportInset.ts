// visualViewport → --vv-kbd:软键盘遮挡高度写根变量,composer/sheet/弹层锚位
// 经 var() 消费(CSS 侧决策见 spec.css 移动壳段)。挂 MobileFrame 一处:
// 桌面不挂,卸载复位 0px。rAF 合帧 —— 键盘动画期 resize 连发不逐帧写。
// Same site also hosts the float-space measurement (readMobileFloatSpace):
// .mobile-shell's padding box IS the fixed-position containing block; the
// usable band = shell minus safe-area and the composer top edge.
import { useEffect, useRef, useState } from 'react';
import { computeKeyboardInset, type MobileFloatSpace } from './mobileShell';

/** --vv-kbd 现值(px):写侧是本 hook;读侧给 sheet 拖拽的
 *  「可用舞台高」归一化用 —— 键盘期 availH = shell 高 − 本值。
 *  var 未写/解析失败归 0(无 visualViewport 环境 = 无遮挡)。 */
export function readVvKbdPx(): number {
    const n = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--vv-kbd'));
    return Number.isFinite(n) ? n : 0;
}

/** Measures the mobile float coordinate space. .mobile-shell's backdrop-filter
 *  makes it the containing block for position:fixed descendants — a float
 *  rect's (x,y) is an offset from its padding box, so the coordinate origin =
 *  border box top + border width (clientLeft/Top) and the box size =
 *  clientWidth/Height (padding included, no scrollbar).
 *  Usable band: top/right/bottom/left resolve env(safe-area-inset-*) via the
 *  .mob-safe-probe element; the band bottom additionally stops at the composer
 *  dock's top edge — the composer lifts with --vv-kbd, the band shrinks with
 *  it, so the input is never covered by a float.
 *  Returns the CB origin (client coordinates, for pointer math) + the
 *  MobileFloatSpace; null when no shell exists (desktop). */
export function readMobileFloatSpace(anchor?: Element | null): { ox: number; oy: number; sp: MobileFloatSpace } | null {
    const shell = anchor?.closest('.mobile-shell') ?? document.querySelector('.mobile-shell');
    if (!(shell instanceof HTMLElement)) return null;
    const r = shell.getBoundingClientRect();
    const probe = shell.querySelector('.mob-safe-probe');
    const ps = probe ? getComputedStyle(probe) : null;
    const inset = (k: 'Top' | 'Right' | 'Bottom' | 'Left'): number =>
        (ps ? Number.parseFloat(ps[`padding${k}`] as string) : 0) || 0;
    const ox = r.left + shell.clientLeft;
    const oy = r.top + shell.clientTop;
    const dock = shell.querySelector('.composer-dock');
    const dockTop = dock ? dock.getBoundingClientRect().top - oy : Number.POSITIVE_INFINITY;
    return {
        ox,
        oy,
        sp: {
            w: shell.clientWidth,
            h: shell.clientHeight,
            top: inset('Top'),
            bottom: Math.min(shell.clientHeight - inset('Bottom'), dockTop),
            left: inset('Left'),
            right: inset('Right'),
        },
    };
}

/* ——— Float usable-band change subscription ———
 * The float band (readMobileFloatSpace) shrinks whenever the viewport does:
 * iOS keyboard lifts the composer via --vv-kbd (vv resize/scroll), Android
 * resizes-content shrinks the layout itself (window resize), rotations and
 * split-screen change both. Subscribers re-fit display geometry on every
 * rAF-merged tick; listeners attach on first subscriber and detach on last. */
const bandSubs = new Set<() => void>();
let bandRaf = 0;

const bandSchedule = () => { if (!bandRaf) bandRaf = requestAnimationFrame(bandFire); };
function bandFire() {
    bandRaf = 0;
    for (const cb of [...bandSubs]) { try { cb(); } catch { /* one bad slot must not starve the rest */ } }
}
function setBandArmed(armed: boolean) {
    const vv = window.visualViewport;
    const on = () => {
        window.addEventListener('resize', bandSchedule);
        vv?.addEventListener('resize', bandSchedule);
        vv?.addEventListener('scroll', bandSchedule);
    };
    const off = () => {
        window.removeEventListener('resize', bandSchedule);
        vv?.removeEventListener('resize', bandSchedule);
        vv?.removeEventListener('scroll', bandSchedule);
        if (bandRaf) { cancelAnimationFrame(bandRaf); bandRaf = 0; }
    };
    if (armed) on(); else off();
}

/** Subscribe to usable-band changes. Returns the unsubscribe. */
export function subscribeFloatBand(cb: () => void): () => void {
    bandSubs.add(cb);
    if (bandSubs.size === 1) setBandArmed(true);
    return () => {
        bandSubs.delete(cb);
        if (bandSubs.size === 0) setBandArmed(false);
    };
}

/** React form of subscribeFloatBand — a re-render tick per band change. */
export function useFloatBandTick(): number {
    const [tick, setTick] = useState(0);
    useEffect(() => subscribeFloatBand(() => setTick((t) => t + 1)), []);
    return tick;
}

/** onKbd: called with the recomputed --vv-kbd px on every update (0 = keyboard
 *  closed). Forwarded through a ref so callers don't re-arm the listener. */
export function useViewportInset(onKbd?: (kbdPx: number) => void): void {
    const cbRef = useRef(onKbd);
    cbRef.current = onKbd;
    useEffect(() => {
        const vv = window.visualViewport;
        if (!vv) return; /* 无 visualViewport 的环境(老内核)→ var 缺省 0px */
        const root = document.documentElement;
        let raf = 0;
        const update = () => {
            raf = 0;
            const kbd = computeKeyboardInset(window.innerHeight, vv.height, vv.offsetTop, vv.scale);
            root.style.setProperty('--vv-kbd', `${kbd}px`);
            cbRef.current?.(kbd);
        };
        const schedule = () => { if (!raf) raf = requestAnimationFrame(update); };
        vv.addEventListener('resize', schedule);
        vv.addEventListener('scroll', schedule);
        update();
        return () => {
            vv.removeEventListener('resize', schedule);
            vv.removeEventListener('scroll', schedule);
            if (raf) cancelAnimationFrame(raf);
            root.style.setProperty('--vv-kbd', '0px');
        };
    }, []);
}
