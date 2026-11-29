// 移动壳纯逻辑 —— visualViewport 键盘内边距与 sheet 拖拽收口的裁决函数。
// 零依赖(不引 React/ShellCtx):node --test 直测,hook/组件只做接线。

/** 键盘判定阈值(px):layout↔visual 视口底缘差 ≥ 此值才认作软键盘。
 *  iOS 工具栏收放造成的 innerHeight↔vv.height 常态差约 55–85px,
 *  竖屏软键盘 ≥250px —— 阈值取中,工具栏收放不误判为键盘。 */
export const KEYBOARD_MIN_INSET = 140;

/** sheet 甩动判定(px/ms):|v| ≥ 0.5(≈500px/s)的快速滑动直接越档。 */
export const SHEET_FLICK_V = 0.5;

/** snap 档高(占「可用舞台高」availH 的比率)——与 spec.css .vaul-sheet
 *  [data-snap] 的 calc((100% - var(--vv-kbd)) * r) 同一对数,两端同步改。 */
export const SHEET_SNAP_HALF = 0.54;
export const SHEET_SNAP_FULL = 0.92;

export type SheetSnapTarget = 'closed' | 'half' | 'full';

/** 视口底缘被软键盘遮住的高度(px)。
 *  innerHeight = layout 视口高;vvHeight/vvTop = visualViewport 高与上偏移。
 *  Android interactive-widget=resizes-content 下 layout 随键盘收缩 →
 *  差值≈0,CSS 链(100dvh)已把 composer 抬上去,不再二次垫;
 *  iOS layout 不缩 → 差值 = 键盘遮挡高(减 offsetTop 修正页面上顶)。
 *  差值 < KEYBOARD_MIN_INSET(URL 栏/弹性滚动抖动)归 0;
 *  vvScale>1( pinch 缩放)时几何失真,同样归 0 不乱垫。 */
export function computeKeyboardInset(
    innerHeight: number,
    vvHeight: number,
    vvOffsetTop: number,
    vvScale = 1,
): number {
    if (vvScale > 1.05) return 0;
    const inset = innerHeight - vvHeight - vvOffsetTop;
    return inset >= KEYBOARD_MIN_INSET ? Math.round(inset) : 0;
}

/** 拖拽中的 sheet 高(px):跟手位移 dy = startY − clientY(正 = 向上拖),
 *  下穿 0、上不过「可用舞台高」availH(shell 高 − 键盘遮挡)。
 *  坐标系统一:CSS max-height、drag 归一化、松手阈值吃同一把尺 ——
 *  键盘期 sheet 被 cap 到 availH 仍能拖到 full 档,不再卡 half。 */
export function sheetDragHeight(startH: number, dy: number, availH: number): number {
    return Math.max(0, Math.min(Math.max(0, availH), startH + dy));
}

/** sheet 松手落点:快速下甩(clientY 正增速)直接 closed,快速上甩直接
 *  full;无甩动按「sheet 高 / 可用舞台高」高阈收档(>72 full / >24 half,
 *  与旧 wireMobileSheetDrag 阈值一致)。velocityY 单位 px/ms,向下为正。
 *  sheetH/availH 同为 px —— 键盘期 availH = shell 高 − --vv-kbd,
 *  与 .vaul-sheet 的 max-height: calc(100% - var(--vv-kbd)) 同坐标系。 */
export function resolveSheetSnap(sheetH: number, availH: number, velocityY: number): SheetSnapTarget {
    if (velocityY >= SHEET_FLICK_V) return 'closed';
    if (velocityY <= -SHEET_FLICK_V) return 'full';
    const pct = availH > 0 ? (sheetH / availH) * 100 : 0;
    return pct > 72 ? 'full' : pct > 24 ? 'half' : 'closed';
}

/** 向上展开弹层的卡高上限(px)= 可用舞台高 − 锚点下偏移 − 顶部安全距。
 *  CSS 侧同款:SlashMenu 卡 max-height calc(100% - var(--slash-pop-bottom) - 12px)
 *  —— 锚位 var 已含 --vv-kbd,键盘期 cap 自动收紧,首行不被壳裁。
 *  公式两端保持同步,改一处记得改另一处。 */
export function capMenuAbove(stageH: number, anchorBottom: number, topMargin = 12): number {
    return Math.max(0, stageH - anchorBottom - topMargin);
}

/* ——— Mobile float geometry (v2.0: cardapp-bucket panels may float over the mobile shell) ——— */

/** Usable band for mobile floats (coordinate space = .mobile-shell padding box,
 *  px; the fixed-position containing block is established by the shell's
 *  backdrop-filter — see the .vaul-sheet note in spec.css):
 *  w/h = band box size; top/bottom/left/right = the band's inner edges
 *  (top includes the safe-area inset, bottom = min(box height − safe bottom,
 *  composer dock top), left/right include landscape notches — the notch,
 *  home indicator and composer can never swallow the title bar or drag grips). */
export interface MobileFloatSpace {
    w: number;
    h: number;
    top: number;
    bottom: number;
    left: number;
    right: number;
}

/** Minimum mobile float size (shared lower bound for drag + clamp) — smaller
 *  than the desktop bound: a 320px floor on a 390px-wide screen leaves no room
 *  for a "small window" to mean anything. */
export const MOBILE_FLOAT_MIN_W = 200;
export const MOBILE_FLOAT_MIN_H = 160;
/** Outer margin (px) for default placement and dragging. */
export const MOBILE_FLOAT_MARGIN = 12;

const clampN = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Clamp a rect into the usable band: size shrinks to fit (short screens /
 *  keyboard may go below the min bound), no edge may leave the band — shared
 *  terminus for drag, resize, archive hydration and viewport flips. */
export function clampMobileFloatRect(
    r: { x: number; y: number; w: number; h: number },
    sp: MobileFloatSpace,
): { x: number; y: number; w: number; h: number } {
    const bandW = Math.max(0, sp.w - sp.left - sp.right);
    const bandH = Math.max(0, sp.bottom - sp.top);
    const minW = Math.min(MOBILE_FLOAT_MIN_W, bandW);
    const minH = Math.min(MOBILE_FLOAT_MIN_H, bandH);
    const w = clampN(r.w, minW, Math.max(minW, bandW));
    const h = clampN(r.h, minH, Math.max(minH, bandH));
    const x = clampN(r.x, sp.left, Math.max(sp.left, sp.w - sp.right - w));
    const y = clampN(r.y, sp.top, Math.max(sp.top, sp.bottom - h));
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/** Default placement when no remembered rect exists: ~2/3 width × ~45% height,
 *  parked at the top-right with margin (newest chat lines live at the bottom —
 *  a float over the upper area leaves new messages and the composer visible). */
export function defaultMobileFloatRect(sp: MobileFloatSpace): { x: number; y: number; w: number; h: number } {
    const w = Math.round(sp.w * (2 / 3));
    const h = Math.round(sp.h * 0.45);
    return clampMobileFloatRect({
        x: sp.w - sp.right - w - MOBILE_FLOAT_MARGIN,
        y: sp.top + MOBILE_FLOAT_MARGIN,
        w,
        h,
    }, sp);
}
