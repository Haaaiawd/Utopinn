import type {
    ActiveModelPointer,
    ConnectionProfile,
    ConnectionProfileFormat,
    SecretsResponse,
} from '@utopinn/protocol';

export const PROFILE_SECRET_POOL: Record<ConnectionProfileFormat, string> = {
    openai: 'api_key_custom',
    anthropic: 'api_key_claude',
};

export type ConnectionCredentialPresence = 'user' | 'shared' | 'none' | 'unknown';

export type ConnectionReadinessStatus =
    | 'no-profile'
    | 'legacy'
    | 'missing-credential'
    | 'unknown-credential'
    | 'no-model'
    | 'untested'
    | 'ready'
    | 'failed';

export interface ConnectionReadiness {
    status: ConnectionReadinessStatus;
    ready: boolean;
    profile: ConnectionProfile | null;
    credential: ConnectionCredentialPresence;
    probedAt: number | null;
    modelCount: number;
    /** true = generation is known impossible client-side; false = warn/soft state only. */
    blocking: boolean;
}

export function resolveProfileCredential(
    profile: ConnectionProfile,
    secrets: SecretsResponse | null | undefined,
): ConnectionCredentialPresence {
    if (!secrets) return 'unknown';
    const pool = PROFILE_SECRET_POOL[profile.format] ?? PROFILE_SECRET_POOL.openai;
    const entries = secrets.secrets?.[pool] ?? [];
    if (profile.secretId && entries.some((entry) => entry.id === profile.secretId)) return 'user';
    if (entries.some((entry) => entry.active)) return 'user';
    if (secrets.shared?.[pool]?.active) return 'shared';
    return 'none';
}


export function connectionReadinessToken(status: ConnectionReadinessStatus): string {
    return status.replace(/-([a-z])/g, (_m, ch: string) => ch.toUpperCase());
}

export function profileModelCount(profile: ConnectionProfile): number {
    return (profile.models.checked ?? []).length + (profile.models.manual ?? []).length;
}

export function selectConnectionProfile(
    profiles: ConnectionProfile[],
    activeModel: ActiveModelPointer | null,
): ConnectionProfile | null {
    const enabled = (profiles ?? []).filter((p) => !p.disabled);
    if (!enabled.length) return null;
    if (activeModel?.profileId) {
        const hit = enabled.find((p) => p.id === activeModel.profileId);
        if (hit) return hit;
    }
    return enabled[0] ?? null;
}

export function resolveConnectionReadiness({ profile, secrets, legacySource = '' }: {
    profile: ConnectionProfile | null;
    secrets: SecretsResponse | null | undefined;
    /** Legacy single-slot chat completion source (oai_settings.chat_completion_source). */
    legacySource?: string | null | undefined;
}): ConnectionReadiness {
    if (!profile) {
        const legacy = typeof legacySource === 'string' && legacySource.trim().length > 0;
        return {
            status: legacy ? 'legacy' : 'no-profile', ready: false, profile: null,
            credential: 'unknown', probedAt: null, modelCount: 0, blocking: false,
        };
    }
    const credential = resolveProfileCredential(profile, secrets);
    const modelCount = profileModelCount(profile);
    const probe = profile.models.lastProbe ?? null;
    const base = {
        ready: false,
        profile,
        credential,
        probedAt: probe?.at ?? null,
        modelCount,
        blocking: false,
    };
    if (credential === 'unknown') return { ...base, status: 'unknown-credential' };
    if (credential === 'none') return { ...base, status: 'missing-credential', blocking: true };
    if (modelCount === 0) return { ...base, status: 'no-model', blocking: true };
    if (!probe) return { ...base, status: 'untested' };
    if (probe.ok) return { ...base, status: 'ready', ready: true };
    return { ...base, status: 'failed' };
}
