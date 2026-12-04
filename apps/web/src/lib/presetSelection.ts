// Active-preset selection rules. The configured pointer is user data:
// a dangling name stays visible as missing instead of being silently
// rewritten or replaced by a fallback/mock preset.

export interface PresetSelection {
    activePresetId: string;
    missingPresetName: string | null;
}

export function cleanPresetName(raw: string | null | undefined): string {
    return String(raw ?? '').trim().replace(/\.json$/i, '');
}

function cleanList(names: readonly string[]): string[] {
    return names.map((n) => cleanPresetName(n)).filter(Boolean);
}

/**
 * Resolve the server preset list against the stored settings pointer.
 * - existing configured preset → active, no missing state
 * - missing configured preset → keep pointing at it and report it missing
 * - no configured preset → first available preset is the initial default
 */
export function resolvePresetSelection(names: readonly string[], configuredRaw: string | null | undefined): PresetSelection {
    const available = cleanList(names);
    const configured = cleanPresetName(configuredRaw);
    if (configured) {
        return {
            activePresetId: configured,
            missingPresetName: available.includes(configured) ? null : configured,
        };
    }
    return { activePresetId: available[0] ?? '', missingPresetName: null };
}

/**
 * The only name allowed to enter the preset-doc read lane. Before the first
 * real list hydration nothing is loadable — offline mock ids must never be
 * probed against the server. A dangling configured preset is equally blocked.
 */
export function loadableActivePresetName(activePresetId: string, names: readonly string[], hydrated: boolean): string | null {
    if (!hydrated) return null;
    const active = cleanPresetName(activePresetId);
    return active && cleanList(names).includes(active) ? active : null;
}
