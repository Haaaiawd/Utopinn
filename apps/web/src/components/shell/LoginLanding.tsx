// Standalone split-screen login landing — this IS the whole page when there
// is no session; the app shell never mounts underneath (App.tsx AuthGate).
//
// Wide (>=900px): brand aside + form panel ~55:45. The brand column is real
// content — LogoU (same geometry as favicon/PWA marks), wordmark and one
// product line — over the public bundle wallpaper with a token-gradient
// fallback painted underneath, so a missing image degrades to color, never
// to a broken frame. Narrow (<900px): the brand column collapses to a top
// banner and the form panel takes the rest; the form stays reachable under
// an open keyboard because the gate scrolls inside the panel.
//
// Not the ambience layer: AmbientBackdrop reads shell ctx (stBg/chatBgLock)
// which a guest cannot have — stBg is null pre-login by definition — so the
// landing paints its own background from tokens + this public asset instead
// of growing a third ambience tier (see PR #62's two-layer model).

import { useEffect, useRef } from 'react';
import { useI18n } from '../../i18n';
import { postLoginTarget } from '../../lib/postLoginTarget';
import { LogoU } from '../LogoU';
import { LoginGate } from './LoginGate';

/* ——— composer 未发送草稿的会话内救援存储 ———
 * 只存当前输入框文本:键编码账号 handle + chat id,值仅 {text,createdAt};
 * 密码、session、token、聊天正文永远不进这里。sessionStorage 本身即
 * 本标签页作用域;隐私模式/配额异常一律静默降级,绝不阻断登录或输入。 */
export const COMPOSER_DRAFT_MAX_CHARS = 8000;
const COMPOSER_DRAFT_PREFIX = 'utopinn.composerDraft.';
const COMPOSER_RESCUE_PREFIX = 'utopinn.composerDraft.rescue.';

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const keyPart = (v: string) => encodeURIComponent(v).replace(/\./g, '%2E');
const validScopePart = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

export function composerDraftKey(account: string, chatId: string): string | null {
    if (!validScopePart(account) || !validScopePart(chatId)) return null;
    return `${COMPOSER_DRAFT_PREFIX}${keyPart(account)}.${keyPart(chatId)}`;
}

function draftStore(store?: DraftStorage): DraftStorage | null {
    if (store) return store;
    try { return window.sessionStorage; } catch { return null; }
}

export function saveComposerDraft(account: string, chatId: string, text: string, store?: DraftStorage): boolean {
    const key = composerDraftKey(account, chatId);
    const target = draftStore(store);
    if (!key || !target || typeof text !== 'string') return false;
    try {
        if (!text) {
            target.removeItem(key);
            return true;
        }
        const clipped = text.slice(0, COMPOSER_DRAFT_MAX_CHARS);
        target.setItem(key, JSON.stringify({ text: clipped, createdAt: Date.now() }));
        return true;
    } catch {
        return false;
    }
}

/** 读取即消费:先取出并删除,再严格验形;坏 JSON/超形/超长都不恢复。 */
export function consumeComposerDraft(account: string, chatId: string, store?: DraftStorage): string | null {
    const key = composerDraftKey(account, chatId);
    const target = draftStore(store);
    if (!key || !target) return null;
    let raw: string | null;
    try {
        raw = target.getItem(key);
        target.removeItem(key);
    } catch {
        return null;
    }
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        const rec = parsed as Record<string, unknown>;
        if (!Object.keys(rec).every((k) => k === 'text' || k === 'createdAt')) return null;
        if (typeof rec.text !== 'string' || !rec.text || rec.text.length > COMPOSER_DRAFT_MAX_CHARS) return null;
        if (rec.createdAt !== undefined && (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt))) return null;
        return rec.text;
    } catch {
        return null;
    }
}

function rescueKey(account: string): string | null {
    if (!validScopePart(account)) return null;
    return `${COMPOSER_RESCUE_PREFIX}${keyPart(account)}`;
}

/** 过期瞬间的「回到原会话」指针。它只指 chat id;正文仍在账号+chat 双键下。 */
export function markComposerDraftRescue(account: string, chatId: string, store?: DraftStorage): boolean {
    const key = rescueKey(account);
    const target = draftStore(store);
    if (!key || !target || !validScopePart(chatId)) return false;
    try {
        target.setItem(key, JSON.stringify({ chatId, createdAt: Date.now() }));
        return true;
    } catch {
        return false;
    }
}

export function consumeComposerDraftRescue(account: string, store?: DraftStorage): string | null {
    const key = rescueKey(account);
    const target = draftStore(store);
    if (!key || !target) return null;
    let raw: string | null;
    try {
        raw = target.getItem(key);
        target.removeItem(key);
    } catch {
        return null;
    }
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        const rec = parsed as Record<string, unknown>;
        if (!Object.keys(rec).every((k) => k === 'chatId' || k === 'createdAt')) return null;
        if (!validScopePart(rec.chatId) || rec.chatId.length > 4096) return null;
        if (rec.createdAt !== undefined && (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt))) return null;
        return rec.chatId;
    } catch {
        return null;
    }
}

interface LoginLandingProps {
    unreachable?: boolean;
    onRetry?: () => void;
    /** 真 401/403 会话死亡后的内联说明;文案由调用方按 locale 供给。 */
    expired?: { title: string; body: string };
}

export function LoginLanding({ unreachable = false, onRetry, expired }: LoginLandingProps) {
    const { t } = useI18n();
    const landingRef = useRef<HTMLDivElement>(null);

    // iOS Safari resizes only the VISUAL viewport for the virtual keyboard —
    // layout (and therefore 100dvh + height media queries) never sees it, and
    // interactive-widget=resizes-content is Chromium-only. While the keyboard
    // is up, pin the landing to the visual viewport so the form's scroller
    // keeps the submit button reachable, and flag .kb-open so the brand
    // field collapses (spec.css).
    useEffect(() => {
        const vv = window.visualViewport;
        const el = landingRef.current;
        if (!vv || !el) return;
        const apply = () => {
            const kb = vv.height < window.innerHeight * 0.72;
            el.classList.toggle('kb-open', kb);
            el.style.top = kb ? `${vv.offsetTop}px` : '';
            el.style.height = kb ? `${vv.height}px` : '';
        };
        apply();
        vv.addEventListener('resize', apply);
        vv.addEventListener('scroll', apply);
        return () => {
            vv.removeEventListener('resize', apply);
            vv.removeEventListener('scroll', apply);
        };
    }, []);

    const authState = unreachable ? 'unreachable' : expired ? 'expired' : 'guest';
    return (
        <div className="login-landing" ref={landingRef} data-auth-state={authState}>
            <aside className="login-brand">
                <div className="login-brand-art" aria-hidden="true" />
                <div className="login-brand-scrim" aria-hidden="true" />
                <div className="login-brand-body">
                    <div className="login-brand-mark">
                        <LogoU size={36} />
                        <span>Utopinn</span>
                    </div>
                    <p className="login-brand-tag">{t('login.landing.tagline')}</p>
                    <p className="login-brand-sub">{t('login.landing.sub')}</p>
                </div>
            </aside>
            <main className="login-panel" data-theme="light">
                {!unreachable && expired && (
                    <div
                        role="status"
                        style={{
                            flex: '0 0 auto',
                            boxSizing: 'border-box',
                            width: 'min(420px, calc(100% - 32px))',
                            margin: '14px auto 0',
                            padding: '10px 12px',
                            border: '1px solid var(--border-strong)',
                            borderLeft: '4px solid var(--status-warn)',
                            borderRadius: 'var(--radius)',
                            background: 'var(--bg-surface)',
                            color: 'var(--fg-secondary)',
                            fontSize: 'var(--fs-ui)',
                            lineHeight: 1.45,
                        }}
                    >
                        <strong style={{ display: 'block', color: 'var(--fg-primary)', fontSize: 'var(--fs-ui-lg)' }}>{expired.title}</strong>
                        <span>{expired.body}</span>
                    </div>
                )}
                {unreachable ? (
                    <div className="login-gate">
                        <div className="login-form" role="status">
                            <div className="login-form-head">
                                <LogoU size={24} />
                                <span>{t('login.unreachable.title')}</span>
                            </div>
                            <p className="login-note">{t('login.unreachable.desc')}</p>
                            <button
                                type="button"
                                onClick={onRetry}
                                style={{
                                    marginTop: 2,
                                    border: 'none',
                                    borderRadius: 'var(--radius)',
                                    padding: '12px 14px',
                                    cursor: 'pointer',
                                    background: 'var(--brand)',
                                    color: 'var(--brand-fg)',
                                    fontSize: 'var(--fs-ui-lg)',
                                    fontWeight: 600,
                                }}
                            >
                                {t('login.unreachable.retry')}
                            </button>
                        </div>
                    </div>
                ) : (
                    <LoginGate postLoginUrl={postLoginTarget(window.location)} />
                )}
            </main>
        </div>
    );
}
