/** Composer submit routing, extracted so the side-effect order is testable.
 *  `decide` is pure; `dispatch` owns the commit boundary: unavailable input
 *  never clears the draft or enters generation/script/user-write handlers. */
export type ComposerSendDecision =
    | { kind: 'ignore' }
    | { kind: 'unavailable' }
    | { kind: 'continue' }
    | { kind: 'script'; script: string }
    | { kind: 'message'; text: string };

export interface ComposerSendInput {
    text: string;
    slashEnabled: boolean;
    forceCmd?: boolean;
    /** True when the current surface has no messenger write/generation backend. */
    messengerUnavailable?: boolean;
}

export type ComposerSendEffect = void | Promise<void>;

export interface ComposerSendHandlers {
    onUnavailable: () => ComposerSendEffect;
    onClearDraft: () => void;
    onResetComposer: () => void;
    onGenerate: (type: 'continue') => ComposerSendEffect;
    onScript: (script: string) => ComposerSendEffect;
    onUserMessage: (text: string) => ComposerSendEffect;
}

export function decideComposerSend({
    text,
    slashEnabled,
    forceCmd = false,
    messengerUnavailable = false,
}: ComposerSendInput): ComposerSendDecision {
    const v = text.trim();
    if (!v) return { kind: 'ignore' };
    if (v === '/' && slashEnabled) return { kind: 'ignore' };
    if (messengerUnavailable) return { kind: 'unavailable' };
    if (v.startsWith('/') && (slashEnabled || forceCmd)) {
        if (/^\/continue(?:\s|$)/i.test(v)) return { kind: 'continue' };
        return { kind: 'script', script: v };
    }
    return { kind: 'message', text: v };
}

export function dispatchComposerSend(decision: ComposerSendDecision, handlers: ComposerSendHandlers): ComposerSendEffect {
    if (decision.kind === 'ignore') return;
    if (decision.kind === 'unavailable') return handlers.onUnavailable();
    handlers.onClearDraft();
    handlers.onResetComposer();
    if (decision.kind === 'continue') return handlers.onGenerate('continue');
    if (decision.kind === 'script') return handlers.onScript(decision.script);
    return handlers.onUserMessage(decision.text);
}
