import { useI18n } from '../i18n';
import { useShell } from '../kernel/context';
import { Icon } from './Icon';
import { openImportModal } from './shell/overlayBus';

/** Missing active-preset notice. The dangling settings pointer is shown as
 *  user data and never rewritten here; the only actions are explicit choose
 *  or import. Rendered only by real selection/editing surfaces. */
export function MissingPresetNotice() {
    const { t } = useI18n();
    const s = useShell();
    if (!s.live || !s.missingPresetName) return null;
    const choose = () => {
        s.setView('studio');
        s.setStudioNav('presets');
    };
    return (
        <div className="rounded-xl border px-3 py-2.5" style={{ borderColor: 'rgba(251, 191, 36, 0.35)', background: 'rgba(251, 191, 36, 0.08)' }}>
            <div className="flex items-start gap-2">
                <span className="mt-0.5 shrink-0 text-[color:var(--status-warning,#f59e0b)]"><Icon name="warning" size={15} /></span>
                <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-medium text-[color:var(--fg-primary)]">{t('preset.missing.title')}</div>
                    <div className="mt-1 break-all font-mono-ui text-[11px] text-[color:var(--fg-secondary)]">{s.missingPresetName}</div>
                    <div className="mt-1 text-[11px] leading-relaxed text-[color:var(--fg-muted)]">{t('preset.missing.desc')}</div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                        <button type="button" className="rounded-lg px-2.5 py-1 text-[11.5px] font-medium" style={{ background: 'var(--brand)', color: 'var(--brand-fg)' }} onClick={choose}>
                            {t('preset.missing.choose')}
                        </button>
                        <button type="button" className="rounded-lg border border-[color:var(--border-hairline)] px-2.5 py-1 text-[11.5px] font-medium text-[color:var(--fg-primary)]" onClick={openImportModal}>
                            {t('preset.missing.import')}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
