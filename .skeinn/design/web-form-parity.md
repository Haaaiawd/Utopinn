# Web 双形态 parity 与壳层硬化

- Kind: experience / system
- Status: implemented(2026-11-27,PR #62/#64/#67/#68/#69 后)
- 作用面:`apps/web/src/lib/mobileParity.ts`、`apps/web/tests/mobile-parity.test.mjs`、`styles/tokens.css`、`spec.css`、launcher/ambience/login shell

## 结论先行

移动 web 不是「桌面 UI 缩小后看缺什么」。当前契约是：

1. **只允许一个壳层分叉**:`App.tsx` 的 desktop shell / `MobileFrame` 是结构分叉点；领域功能(view/panel/ctbar/studio/settings)继续走共享贡献点，不在每个功能里各裂一次。
2. **每个 JS 级 `isMobile` 决策都必须登记**:`mobileParity.ts` 是唯一 fork manifest。每个条目写清移动端得到什么等价物、为什么这个差异是 intentional。`mobile-parity.test.mjs` 扫源码:未登记的新分叉=失败；登记失效=失败。
3. **密度/尺寸/存在性归 CSS twin**:`html[data-vp]` + `mob:` variant + `.desk-only/.mob-only`;能用 CSS 表达的适配不许进 JS fork manifest。
4. **gate 必须有等价触达或诚实态**:移动端没有浮窗概念，但 sheet snap 是同一能力宿主；不能静默少功能。

## 壳层硬化事实

- **ambience 两层 alpha**:overlay surfaces 不再透穿 backdrop;`ui_ambience` 深合并，窄写不丢未知键；override pin 与 slider 值解耦。
- **退化必须留痕**:壁纸缺失/降级不是无声消失，UI 给 degraded trace。
- **launcher pinned bucket**:核心面板有常驻推荐槽，不靠用户从全量列表里猜。
- **LogoU 单事实源**:rail/favicon/PWA/login brand 使用同一几何，不再多处画不同 logo。

## 登录落地页边界

匿名访客看到的是独立 `LoginLanding`,不是先在 DOM 里挂完整 shell 再遮一层登录框。

- 宽屏:品牌列 + 表单列；窄屏:品牌收缩为顶部 banner,表单面板内部滚动。
- iOS/visualViewport 键盘弹出时锁定可视高度并切换 `.kb-open`,提交按钮必须仍可触达。
- landing 不复用 ambience shell ctx(游客没有 stBg/chatBgLock);它用公共壁纸 + token gradient fallback,缺图退成颜色而不是破框。

## 假完整陷阱

- 桌面功能在移动端「理论上还能打开」但藏在不可达 sheet/浮窗里——按 parity contract 这是缺功能，不是适配。
- 新增 `isMobile ?` 分支却没登记 `mobileParity.ts`——测试必须红。
- 登录页下面已经挂载完整应用 shell——匿名用户不该拿到 shell DOM。
