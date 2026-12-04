// Named-doc private read helper. Luker resource cache requires the query
// account to exactly match the authenticated handle; /api/users/me is the
// only authoritative source. No cache and no default fallback: logout or
// account switch cannot reuse a stale handle, and accounts-off naturally
// yields default-user from me.
import { getMe } from './account.ts';
import { apiGet } from './client.ts';

async function currentAccountQuery(): Promise<string> {
    const me = await getMe();
    return `?account=${encodeURIComponent(me.handle)}`;
}

export async function listNamedDocs(bucket: string): Promise<string[]> {
    const accountQ = await currentAccountQuery();
    const d = await apiGet<{ names?: string[] }>(`/api/utopinn/named-docs/${encodeURIComponent(bucket)}${accountQ}`);
    return Array.isArray(d.names) ? d.names : [];
}

export async function getNamedDoc<T>(bucket: string, name: string): Promise<T> {
    const accountQ = await currentAccountQuery();
    return apiGet<T>(`/api/utopinn/named-docs/${encodeURIComponent(bucket)}/${encodeURIComponent(name)}${accountQ}`);
}
