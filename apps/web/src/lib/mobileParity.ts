/**
 * Mobile/desktop feature-parity contract — the executable registry.
 *
 * Every form-factor decision point in src/ (any `isMobile` read that picks
 * a branch: && / || / ternary / if / negation) must be declared here, keyed
 * by file + a substring that spans the flag token on the decision line.
 * The contract test (tests/mobile-parity.test.mjs) scans the source and
 * fails when:
 *   - a flagged decision read is covered by no entry → new silent asymmetry
 *   - an entry's sites no longer pin a flag read   → stale declaration
 *
 * Each entry states what mobile gets instead (`mobile`) and why the split
 * is intentional (`why`) — so "feature missing on mobile" is always a
 * written decision, never an accident. Size/density/presence adaptations
 * do NOT live here: they belong to the CSS twin (mob: variant +
 * .desk-only/.mob-only reading html[data-vp]) and carry no JS branch.
 *
 * The scanner excludes this file by name (its `sites` substrings
 * necessarily quote the flag identifier).
 */

export type ForkKind =
    | 'mechanism' /* the flag plumbing itself (definition, data-vp writer) */
    | 'layout'    /* whole-shell/view structural fork */
    | 'behavior'  /* different action/target on mobile */
    | 'gate';     /* feature intentionally unavailable, with honest state */

export interface ParityFork {
    id: string;
    /** File relative to apps/web/src. */
    file: string;
    /** Substrings — each must contain the flag token and cover a flagged
     *  read on its line. Include the fork's action/context too: a bare
     *  `if (s.isMobile)` claims every identical same-line condition. */
    sites: string[];
    kind: ForkKind;
    /** What mobile users get instead (the parity answer). */
    mobile: string;
    /** Why this is an intentional split, not a missing feature. */
    why: string;
}

export const MOBILE_PARITY: readonly ParityFork[] = [
    {
        id: 'shell.root-fork',
        file: 'App.tsx',
        sites: ['{isMobile ? ('],
        kind: 'layout',
        mobile: 'MobileFrame: drawer nav + bottom-sheet workbench + full-bleed stage',
        why: 'The single intentional shell split. Everything below it is shared via contribution points (view/panel/ctbar), so domains never fork twice.',
    },
    {
        id: 'shell.data-vp',
        file: 'App.tsx',
        sites: ['dataset.vp = isMobile ?'],
        kind: 'mechanism',
        mobile: 'Same flag mirrored to html[data-vp] for the CSS twin (mob:, desk-only/mob-only)',
        why: 'Mechanism, not a fork — lets CSS express the same truth incl. ?vp= forced mode.',
    },
    {
        id: 'workbench.float-collapse',
        file: 'App.tsx',
        sites: ['!isMobile || floatOrder.length === 0'],
        kind: 'behavior',
        mobile: 'On flip→mobile only non-cardapp floats re-dock (hint explains); cardapp floats survive and re-clamp to the shell band',
        why: 'v2.0 reversed the no-float decision for cardapp-category panels — the card UI trapped in the sheet is exactly what needs a floating window. Other panel types keep the old archive-on-flip semantic.',
    },
    {
        id: 'workbench.float-geom',
        file: 'App.tsx',
        sites: ['const m = isMobile ? readMobileFloatSpace() : null'],
        kind: 'behavior',
        mobile: 'Float rects clamp to/seed from the .mobile-shell usable band (safe-area + composer-aware); desktop keeps window-viewport clamp + cascade',
        why: 'The fixed-position containing block on mobile is the phone shell, not the window — geometry must be measured in its coordinate space. The same read line is shared by the clamp, anchor-clamp (pill bounds) and seed helpers, so it legitimately flags once per call site.',
    },
    {
        id: 'panel.open-sheet-snap',
        file: 'App.tsx',
        sites: ["if (isMobile) setSheetSnap('half')", 'if (isMobile) setSheetSnap(registry.find'],
        kind: 'behavior',
        mobile: 'openPanel raises the bottom sheet (half; cardapp goes full)',
        why: 'Same panels, different host: sheet snap replaces "open workbench column". Content identical.',
    },
    {
        id: 'workbench.select-tab-cardapp',
        file: 'App.tsx',
        sites: ['if (isMobile && registry.find'],
        kind: 'behavior',
        mobile: 'Selecting a cardapp tab bumps sheet to full (iframe needs real height)',
        why: 'Density adaptation of the same panel set, not a feature difference.',
    },
    {
        id: 'nav.gotoView-domain-map',
        file: 'App.tsx',
        sites: ['isMobile && !deep'],
        kind: 'behavior',
        mobile: "plugins→settings sheet, studio→hub, home→chat; deep nav (deep=true) bypasses the map",
        why: 'Mobile has one full-page surface per domain; mapping keeps every ViewId reachable. Deep navigation still lands.',
    },
    {
        id: 'workbench.detach',
        file: 'App.tsx',
        sites: ["if (isMobile && cat !== 'cardapp') return;"],
        kind: 'gate',
        mobile: "cardapp-category panels detach into a real floating window (v2.0); other panel types still no-op — the sheet remains their detached surface",
        why: 'The blanket no-float gate was reversed for the cardapp bucket: the card UI lives in that iframe, so it is the one surface that must float over chat. System panels keep sheet reach; the button only appears on cardapp tabs.',
    },
    {
        id: 'workbench.detach-sheet-close',
        file: 'App.tsx',
        sites: ["if (isMobile) { setSheetSnap('closed'); showHint(t('mob.float.raised')); }"],
        kind: 'behavior',
        mobile: 'Detach also closes the sheet and toasts where the panel went — the float sits over the chat stage',
        why: 'Raising a float out of an open sheet would leave the tray covering the stage; closing it is sequencing, not a feature difference.',
    },
    {
        id: 'workbench.dock-sheet-reopen',
        file: 'App.tsx',
        sites: ["if (isMobile) setSheetSnap(registry.find('panel.type', (c) => c.type === type)?.category === 'cardapp' ? 'full' : 'half')"],
        kind: 'behavior',
        mobile: 'Docking a float reopens the sheet at the same snap rules as openPanel (cardapp → full)',
        why: 'Without this the panel would land inside a closed sheet — indistinguishable from losing it.',
    },
    {
        id: 'workbench.expand-fill',
        file: 'App.tsx',
        sites: ['wbExpand && workbenchOpen && !isMobile'],
        kind: 'gate',
        mobile: 'Sheet full snap gives the same "panel takes over the stage" affordance',
        why: 'Expanding a dock column is meaningless without a dock column. Button hidden via desk-only.',
    },
    {
        id: 'overlay.settings-fork',
        file: 'App.tsx',
        sites: ['{!isMobile && <SettingsModal'],
        kind: 'layout',
        mobile: 'MobileSettingsSheet (full page) inside MobileFrame; SettingsSheet (modal) on desktop — both render the shared SettingsTabContent',
        why: 'Shell fork only — the test asserts both overlays consume SettingsTabContent, so tabs can never drift apart.',
    },
    {
        id: 'launcher.autofocus',
        file: 'components/shell/Workbench.tsx',
        sites: ['autoFocus={!isMobile}'],
        kind: 'behavior',
        mobile: 'No autofocus — keyboard would fight the sheet open animation; focus still works on tap',
        why: 'Input method difference, not a feature difference.',
    },
    {
        id: 'panel.float-windows',
        file: 'components/shell/Workbench.tsx',
        sites: ['const floating = floatIdx >= 0 && (!isMobile'],
        kind: 'gate',
        mobile: "cardapp-category slots render as .floating-win/.mob-float-pill inside the sheet DOM — fixed-position escapes to the .mobile-shell containing block (spec.css keeps .vaul-sheet transform/backdrop-free for this)",
        why: 'v2.0 mobile float is scoped to the cardapp bucket — same PoolSlot machinery as desktop, so detach/dock stays a className swap with zero iframe remount. Other categories keep the sheet as their host.',
    },
    {
        id: 'panels.studio-nav-close-sheet',
        file: 'components/panels/SpecPanels.tsx',
        sites: ["if (s.isMobile) s.setSheetSnap('closed')"],
        kind: 'behavior',
        mobile: 'Worldbook deep-link first closes the sheet so the studio page is actually visible',
        why: 'Navigation sequencing, not a feature difference — the destination is identical.',
    },
    {
        id: 'panel.auto.open-studio-collapse-sheet',
        file: 'components/panels/AutomationPanel.tsx',
        sites: ["if (s.isMobile) s.setSheetSnap('closed');"],
        kind: 'behavior',
        mobile: '"Open in Studio" collapses the bottom sheet first, then deep-navs to studio → quickreplies',
        why: 'The sheet only exists inside MobileFrame — desktop has no tray over the stage, so there is nothing to collapse. Same destination on both form factors; the extra step is sequencing, same as panels.studio-nav-close-sheet.',
    },
    {
        id: 'theater.portrait-hint',
        file: 'features/stagepack.tsx',
        sites: ['!immersive || !s.isMobile'],
        kind: 'behavior',
        mobile: '"Rotate device" hint only sampled in mobile immersive mode',
        why: 'Desktop has no orientation to rotate — the hint would be noise.',
    },
    {
        id: 'theater.orientation-lock',
        file: 'features/stagepack.tsx',
        sites: ['if (!s.isMobile) return;'],
        kind: 'behavior',
        mobile: 'screen.orientation.lock("landscape") attempted; failure falls back to the rotate hint',
        why: 'Orientation API only exists on mobile shells.',
    },
    {
        id: 'theater.auto-fullscreen',
        file: 'features/stagepack.tsx',
        sites: ['if (s.isMobile) enterFs();'],
        kind: 'behavior',
        mobile: 'Immersive stage tries real fullscreen on mount (browser may refuse without gesture → overlay fallback)',
        why: 'Desktop theatre stays windowed by design; fullscreen is the mobile immersion path.',
    },
    {
        id: 'stage.sidebar-btn',
        file: 'components/stage/CenterStage.tsx',
        sites: ['(s.isMobile || !s.sidebarOpen)', 's.isMobile ? s.setMobileDrawer'],
        kind: 'behavior',
        mobile: 'Same "get the sidebar back" affordance → opens drawer instead of toggling the column',
        why: 'One button, two hosts. Visibility rule (show when sidebar absent) unchanged.',
    },
    {
        id: 'stage.composer-pop-anchor',
        file: 'components/stage/StageFrame.tsx',
        sites: ['s.isMobile ? 122 : 126', 's.isMobile ? 88 : 92'],
        kind: 'behavior',
        mobile: 'Composer popovers anchor 4px lower (88/122 vs 92/126 base offsets)',
        why: 'Density tuning of the same popovers — expressed in JS because the value also varies with QR space.',
    },
    {
        id: 'stage.token-fmt',
        file: 'components/stage/StageFrame.tsx',
        sites: ["s.isMobile ? `${(lastTokens / 1000).toFixed(1)}k` : lastTokens.toLocaleString()"],
        kind: 'behavior',
        mobile: 'Compact k-format ("12.3k") for the context meter',
        why: 'Same information, denser rendering for a narrower chip.',
    },
    {
        id: 'admin.view-gate',
        file: 'components/views/admin.tsx',
        sites: ['if (s.isMobile)'],
        kind: 'gate',
        mobile: 'Honest empty state (mob.view.noMobile + back-to-chat action) — never a silent missing page',
        why: 'Instance administration is deliberately desktop-scope; the gate is declared and user-visible.',
    },
    {
        id: 'home.layout-fork',
        file: 'components/views/SpecViews.tsx',
        sites: ['if (s.isMobile)'],
        kind: 'layout',
        mobile: 'Mobile home gallery variant: menu button + hero + cover masonry (same cards, same actions)',
        why: 'Whole-view chrome differs per spec; the card set and tap behavior are shared.',
    },
];

/** ViewIds the mobile domain map reroutes — asserted against App.tsx gotoView. */
export const MOBILE_VIEW_MAP: Readonly<Record<string, string>> = {
    plugins: 'settings sheet (openSettings)',
    studio: 'hub',
    home: 'chat',
};
