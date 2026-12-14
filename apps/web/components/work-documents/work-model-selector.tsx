'use client';

import { useMemo, useState } from 'react';
import { Check, ChevronDown, Cpu } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { AI_PROVIDER_ICON_SRCS } from '@dory/ee/ai/provider-options';
import {
    ModelSelector,
    ModelSelectorContent,
    ModelSelectorEmpty,
    ModelSelectorGroup,
    ModelSelectorInput,
    ModelSelectorItem,
    ModelSelectorList,
    ModelSelectorLogo,
    ModelSelectorName,
    ModelSelectorTrigger,
} from '@/components/ai-elements/model-selector';
import { Button } from '@/registry/new-york-v4/ui/button';
import { workSelectionKey, type WorkModelCatalog } from '@/lib/work-documents/model-selection';

type ModelOption = WorkModelCatalog['aiModelOptions'][number];
const vendorAliases: Record<string, string> = {
    kimi: 'Moonshot AI',
    glm: 'Z.ai',
    qwen: 'Alibaba',
    'google gemini': 'Google',
};
const vendorIcons: Record<string, string | undefined> = {
    ...AI_PROVIDER_ICON_SRCS,
    'moonshot ai': AI_PROVIDER_ICON_SRCS.kimi,
    'z.ai': AI_PROVIDER_ICON_SRCS.glm,
    alibaba: AI_PROVIDER_ICON_SRCS.qwen,
    'cloudflare gateway': AI_PROVIDER_ICON_SRCS.cloudflare,
    'azure openai': AI_PROVIDER_ICON_SRCS['azure-openai'],
};

function vendorOf(option: ModelOption) {
    const name = option.family?.split(' · ').at(-1) || option.providerLabel || '';
    return vendorAliases[name.toLowerCase()] ?? name;
}

function modelName(option: ModelOption) {
    return [vendorOf(option), option.label].filter(Boolean).join(' · ');
}

function VendorLogo({ vendor }: { vendor?: string }) {
    const src = vendor && vendorIcons[vendor.toLowerCase()];
    return src ? (
        <ModelSelectorLogo provider={vendor} src={src} aria-hidden="true" className="size-4 shrink-0" />
    ) : (
        <Cpu aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    );
}

export function WorkModelSelector({
    catalog,
    value,
    disabled,
    onOpen,
    onChange,
}: {
    catalog?: WorkModelCatalog;
    value: string | null;
    disabled: boolean;
    onOpen: () => void;
    onChange: (key: string | null) => void;
}) {
    const t = useTranslations('WorkDocuments');
    const select = useTranslations('DoryUI.Select');
    const [open, setOpen] = useState(false);
    const { groups, byKey, details } = useMemo(() => {
        const groups = new Map<string, ModelOption[]>();
        const byKey = new Map<string, ModelOption>();
        for (const option of catalog?.aiModelOptions ?? []) {
            const vendor = vendorOf(option);
            const group = groups.get(vendor);
            if (group) group.push(option);
            else groups.set(vendor, [option]);
            byKey.set(workSelectionKey(option.id, option.modelId) ?? option.id, option);
        }
        const details = new Map<ModelOption, string | undefined>();
        for (const group of groups.values()) {
            const names = new Map<string, number>();
            const routes = new Map<string | undefined, number>();
            for (const option of group) {
                const name = option.label.toLowerCase();
                names.set(name, (names.get(name) ?? 0) + 1);
                routes.set(option.modelId, (routes.get(option.modelId) ?? 0) + 1);
            }
            for (const option of group) {
                if ((names.get(option.label.toLowerCase()) ?? 0) > 1) {
                    details.set(option, (routes.get(option.modelId) ?? 0) > 1 ? option.providerLabel : option.modelId);
                }
            }
        }
        return { groups, byKey, details };
    }, [catalog?.aiModelOptions]);
    const defaultModel = byKey.get(catalog?.defaultModelKey ?? '');
    const defaultName = defaultModel ? modelName(defaultModel) : catalog?.defaultModelLabel;
    const defaultLabel = defaultName ? t('FollowModelNamed', { model: defaultName }) : t('FollowModel');
    const active = value ? byKey.get(value) : defaultModel;
    const trigger = value ? (active ? modelName(active) : t('ModelUnavailable')) : defaultLabel;
    const disabledReason = (model?: ModelOption) => (model?.unavailable ? t('ModelUnavailable') : model?.supportsTools === false ? t('ModelNoTools') : null);
    const choose = (key: string | null) => {
        setOpen(false);
        onChange(key);
    };
    return (
        <ModelSelector
            open={open}
            onOpenChange={next => {
                setOpen(next);
                if (next) onOpen();
            }}
        >
            <ModelSelectorTrigger asChild>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={t('ModelPicker')}
                    aria-description={trigger ?? undefined}
                    disabled={disabled}
                    className="ml-auto h-7 min-w-0 max-w-64 gap-1.5 rounded-full px-2.5 text-xs"
                >
                    <VendorLogo vendor={active && vendorOf(active)} />
                    <ModelSelectorName>
                        {trigger}
                        {disabledReason(active) && ' · ' + disabledReason(active)}
                    </ModelSelectorName>
                    <ChevronDown className="size-3 shrink-0 opacity-60" />
                </Button>
            </ModelSelectorTrigger>
            <ModelSelectorContent title={t('ModelPicker')} aria-describedby={undefined}>
                <ModelSelectorInput placeholder={select('SearchPlaceholder')} aria-label={t('ModelPicker')} className="pr-10" />
                <ModelSelectorList className="max-h-[min(60dvh,28rem)]">
                    <ModelSelectorEmpty>{select('Empty')}</ModelSelectorEmpty>
                    <ModelSelectorGroup>
                        <ModelSelectorItem
                            disabled={Boolean(disabledReason(defaultModel))}
                            value="default"
                            keywords={[t('FollowModel'), defaultLabel ?? '']}
                            onSelect={() => choose(null)}
                        >
                            <VendorLogo vendor={defaultModel && vendorOf(defaultModel)} />
                            <ModelSelectorName>
                                {defaultLabel}
                                {disabledReason(defaultModel) && ' · ' + disabledReason(defaultModel)}
                            </ModelSelectorName>
                            {!value && <Check className="size-4" />}
                        </ModelSelectorItem>
                    </ModelSelectorGroup>
                    {Array.from(groups, ([vendor, options]) => (
                        <ModelSelectorGroup key={vendor} heading={vendor || undefined}>
                            {options.map(option => {
                                const key = workSelectionKey(option.id, option.modelId) ?? option.id;
                                const detail = details.get(option);
                                return (
                                    <ModelSelectorItem
                                        disabled={Boolean(disabledReason(option))}
                                        key={key}
                                        value={key}
                                        keywords={[vendor, option.label, option.family ?? '', option.providerLabel ?? '', option.modelId ?? '']}
                                        onSelect={() => choose(key)}
                                    >
                                        <VendorLogo vendor={vendor} />
                                        <ModelSelectorName>
                                            {option.label}
                                            {disabledReason(option) && <span className="ml-2 text-xs text-muted-foreground">{disabledReason(option)}</span>}
                                            {detail && <span className="ml-2 text-xs text-muted-foreground">{detail}</span>}
                                        </ModelSelectorName>
                                        {value === key && <Check className="size-4" />}
                                    </ModelSelectorItem>
                                );
                            })}
                        </ModelSelectorGroup>
                    ))}
                </ModelSelectorList>
            </ModelSelectorContent>
        </ModelSelector>
    );
}
