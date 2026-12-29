import { useState, type ReactNode } from 'react';
import { Database, SquareTerminal, Bot, FileChartColumn, BrainCircuit, Import, Download } from 'lucide-react';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { useTranslations } from 'next-intl';
import { hasCapability, type OrganizationGrants, type OrganizationPermissionMap } from '@dory/shared/types/organization';
import {
    featureCapabilities,
    includesGrant,
    mainFeatures,
    moreFeatures,
    reservedFeatures,
    selectedLevel,
    setFeatureGrants,
    teamFeatures,
    type RoleFeature,
} from '@/lib/organization/role-features';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Switch } from '@/registry/new-york-v4/ui/switch';

const featureIcons = new Map([
    ['Sources', Database],
    ['SQL', SquareTerminal],
    ['Work', Bot],
    ['Reports', FileChartColumn],
    ['Knowledge', BrainCircuit],
    ['Import', Import],
    ['Export', Download],
]);

type Props = {
    sourceAccess?: ReactNode;
    grants: OrganizationGrants;
    permissions: OrganizationPermissionMap;
    onChange: (grants: OrganizationGrants) => void;
    readOnly: boolean;
    builtin: boolean;
    busy: boolean;
};

export function RoleFeatures({ grants, permissions, onChange, readOnly, builtin, busy, sourceAccess }: Props) {
    const t = useTranslations('OrganizationSettings.Management');
    const [fineTune, setFineTune] = useState<string | null>(null);
    function row(feature: RoleFeature) {
        const label = t('Features.' + feature.label);
        const value = selectedLevel(feature, grants);
        const Icon = featureIcons.get(feature.label);
        const caps = featureCapabilities(feature);
        const details = caps
            .filter(cap => includesGrant(grants, cap))
            .map(cap => {
                const [resource, action] = cap.split('.');
                return t('Resources.' + resource) + ' · ' + t('Actions.' + action);
            })
            .join(', ');
        return (
            <div key={feature.label} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                <span className="flex items-center gap-2 font-medium">
                    {Icon && <Icon aria-hidden="true" className="size-4 text-muted-foreground" />}
                    {label}
                </span>
                {readOnly ? (
                    <span className="max-w-full text-muted-foreground">{value === 'Custom' ? details : t('Features.' + value)}</span>
                ) : feature.levels[0].label === 'Allowed' ? (
                    <Switch
                        aria-label={label}
                        checked={value === 'Allowed'}
                        disabled={busy || !hasCapability(permissions, caps[0])}
                        onCheckedChange={on => onChange(setFeatureGrants(grants, caps, on ? caps : []))}
                    />
                ) : (
                    <Select
                        value={fineTune === feature.label ? 'Custom' : value}
                        disabled={busy}
                        onValueChange={key => {
                            if (key === null) return;
                            setFineTune(key === 'Custom' ? feature.label : null);
                            if (key !== 'Custom') onChange(setFeatureGrants(grants, caps, feature.levels.find(v => v.label === key)?.grants ?? []));
                        }}
                    >
                        <SelectTrigger aria-label={label} className="w-full sm:w-52">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="None">{t('Features.None')}</SelectItem>
                            {feature.levels.map(level => (
                                <SelectItem key={level.label} value={level.label} disabled={!level.grants.every(cap => hasCapability(permissions, cap))}>
                                    {t('Features.' + level.label)}
                                </SelectItem>
                            ))}
                            <SelectItem value="Custom">{t('Features.Custom')}</SelectItem>
                        </SelectContent>
                    </Select>
                )}
                {feature.label === 'Sources' && sourceAccess}
                {!readOnly && (value === 'Custom' || fineTune === feature.label) && (
                    <div role="group" aria-label={label} className="grid w-full gap-2 rounded-md bg-muted/50 p-3 sm:grid-cols-2">
                        {caps.map(cap => {
                            const [resource, action] = cap.split('.');
                            return (
                                <label key={cap} className="flex items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={includesGrant(grants, cap)}
                                        disabled={busy || !hasCapability(permissions, cap)}
                                        onCheckedChange={on => onChange(setFeatureGrants(grants, [cap], on ? [cap] : []))}
                                    />
                                    {t('Resources.' + resource)} · {t('Actions.' + action)}
                                </label>
                            );
                        })}
                    </div>
                )}
            </div>
        );
    }
    return (
        <div className="divide-y rounded-md border px-4">
            {mainFeatures.map(row)}
            {(
                [
                    [t('Features.More'), moreFeatures],
                    [t('Features.Team'), builtin ? [...teamFeatures, ...reservedFeatures] : teamFeatures],
                ] as const
            ).map(([title, items]) => (
                <details key={title} className="py-2">
                    <summary className="cursor-pointer py-1 text-sm font-medium">{title}</summary>
                    <div className="divide-y">{items.map(row)}</div>
                </details>
            ))}
        </div>
    );
}
