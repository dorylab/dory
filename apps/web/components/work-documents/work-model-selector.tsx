'use client';

import { useMemo, useRef, useState } from 'react';
import type { WorkReasoningEffort } from '@dory/shared/types/chat';
import * as Slider from '@radix-ui/react-slider';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { Check, ChevronRight, Cpu, RotateCcw } from 'lucide-react';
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
    effort,
    onEffortChange,
    value,
    disabled,
    onOpen,
    onChange,
}: {
    catalog?: WorkModelCatalog;
    effort: WorkReasoningEffort | null;
    onEffortChange: (level: WorkReasoningEffort | null) => void;
    value: string | null;
    disabled: boolean;
    onOpen: () => void;
    onChange: (key: string | null) => void;
}) {
    const t = useTranslations('WorkDocuments');
    const select = useTranslations('DoryUI.Select');
    const [panel, setPanel] = useState(false);
    const dragging = useRef(false);
    const [preview, setPreview] = useState<number>();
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
    const levels = disabledReason(active) ? undefined : active?.reasoningLevels;
    const steps = [null, ...(levels ?? [])];
    const index = preview ?? Math.max(0, steps.indexOf(effort));
    const label = t(`Reasoning.${steps[index] ?? 'auto'}`);
    const modelButton = (
        <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('ModelPicker')}
            aria-description={effort ? trigger + ' · ' + label : trigger}
            disabled={disabled}
            title={trigger}
            className="ml-auto h-7 min-w-0 max-w-[min(16rem,40%)] gap-1 rounded-full px-1.5 py-0 text-[13px] leading-5 font-normal focus-visible:bg-muted focus-visible:ring-0 data-[state=open]:bg-muted"
        >
            <ModelSelectorName>
                {active?.label || trigger}
                {disabledReason(active) && ' · ' + disabledReason(active)}
            </ModelSelectorName>
            {levels?.length ? (
                <span className="grid text-muted-foreground">
                    {/* Reserve the widest localized label so the centered popover stays anchored while dragging. */}
                    {steps.map(step => (
                        <span
                            key={step ?? 'auto'}
                            aria-hidden="true"
                            data-label={t(`Reasoning.${step ?? 'auto'}`)}
                            className="invisible col-start-1 row-start-1 before:content-[attr(data-label)]"
                        />
                    ))}
                    <span className="col-start-1 row-start-1 text-left">{label}</span>
                </span>
            ) : null}
        </Button>
    );
    return (
        <ModelSelector
            open={open}
            onOpenChange={next => {
                setOpen(next);
                if (next) onOpen();
            }}
        >
            {levels?.length ? (
                <Popover
                    open={panel}
                    onOpenChange={next => {
                        dragging.current = false;
                        setPanel(next);
                        setPreview(undefined);
                        if (next) onOpen();
                    }}
                >
                    <PopoverTrigger asChild>{modelButton}</PopoverTrigger>
                    <PopoverContent
                        side="top"
                        align="center"
                        sideOffset={8}
                        collisionPadding={12}
                        aria-label={t('Reasoning.title')}
                        className="w-[min(16rem,calc(100vw-1.5rem))] rounded-2xl bg-popover/95 p-3 shadow-lg backdrop-blur-xl"
                        onCloseAutoFocus={event => {
                            if (open) event.preventDefault();
                        }}
                    >
                        <div className="relative">
                            <div className="min-w-0 px-7 text-center">
                                <div className="text-sm font-medium text-primary" aria-live="polite">
                                    {label}
                                </div>
                                <button
                                    type="button"
                                    className="inline-flex max-w-full cursor-pointer items-center rounded-sm text-xs text-muted-foreground hover:text-foreground"
                                    aria-label={t('ModelPicker')}
                                    disabled={disabled}
                                    onClick={() => {
                                        setPanel(false);
                                        setOpen(true);
                                    }}
                                >
                                    <span className="truncate">{active?.label}</span>
                                    <ChevronRight className="size-3 shrink-0" />
                                </button>
                            </div>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="absolute top-0 right-0 size-7 rounded-full text-muted-foreground"
                                disabled={disabled || !effort}
                                title={t('Reasoning.reset')}
                                aria-label={t('Reasoning.reset')}
                                onClick={() => onEffortChange(null)}
                            >
                                <RotateCcw className="size-4" />
                            </Button>
                        </div>
                        <Slider.Root
                            className="relative mt-3 flex h-6 w-full touch-none items-center select-none"
                            min={0}
                            max={steps.length - 1}
                            step={1}
                            disabled={disabled}
                            value={[index]}
                            onPointerDownCapture={() => {
                                dragging.current = true;
                            }}
                            onLostPointerCapture={() => {
                                dragging.current = false;
                                setPreview(undefined);
                            }}
                            onValueChange={([next]) => {
                                if (dragging.current) setPreview(next);
                            }}
                            onValueCommit={([next]) => {
                                setPreview(undefined);
                                if (steps[next] !== effort) onEffortChange(steps[next]);
                            }}
                        >
                            <Slider.Track className="relative h-full w-full overflow-hidden rounded-full bg-muted ring-1 ring-border">
                                <Slider.Range className="absolute h-full rounded-full bg-primary" />
                                <span className="pointer-events-none absolute inset-y-0 inset-x-3 flex items-center justify-between">
                                    {steps.map((step, i) => (
                                        <span
                                            key={step ?? 'auto'}
                                            className={i < index ? 'size-1 rounded-full bg-primary-foreground/60' : 'size-1 rounded-full bg-muted-foreground/60'}
                                        />
                                    ))}
                                </span>
                            </Slider.Track>
                            <Slider.Thumb
                                aria-label={t('Reasoning.title')}
                                aria-valuetext={label}
                                className="block size-7 cursor-grab rounded-full border border-border bg-primary-foreground shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
                            />
                        </Slider.Root>
                    </PopoverContent>
                </Popover>
            ) : (
                <ModelSelectorTrigger asChild>{modelButton}</ModelSelectorTrigger>
            )}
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
