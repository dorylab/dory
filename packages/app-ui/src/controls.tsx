import { Children, isValidElement, Fragment, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { RetrievalModel } from '@getdory/app-sdk';
import * as Menu from '@radix-ui/react-select';
import * as Modal from '@radix-ui/react-dialog';
import { Check, ChevronDown, LoaderCircle, X } from 'lucide-react';
import { useUiMessages } from './i18n.js';

export function Button({
    variant = 'primary',
    size = 'default',
    className = '',
    ...props
}: ComponentProps<'button'> & {
    variant?: 'primary' | 'outline' | 'ghost' | 'secondary';
    size?: 'default' | 'sm' | 'xs' | 'icon' | 'plain';
}) {
    return <button type="button" className={`dory-button ${className}`} data-size={size} data-variant={variant} {...props} />;
}
export function Input({ className = '', ...props }: ComponentProps<'input'>) {
    return <input className={`${props.type === 'checkbox' ? 'dory-checkbox' : 'dory-input'} ${className}`} {...props} />;
}
export function Textarea({ className = '', ...props }: ComponentProps<'textarea'>) {
    return <textarea className={`dory-input dory-textarea ${className}`} {...props} />;
}
export function Progress({ className = '', ...props }: ComponentProps<'progress'>) {
    return <progress className={`dory-progress ${className}`} {...props} />;
}

// Prefix every value so the empty option remains selectable (Radix reserves '').
function menuItems(children: ReactNode, disabled = false): ReactNode {
    return Children.map(children, child => {
        if (!isValidElement<ComponentProps<'option'> & { label?: string }>(child)) return null;
        const p = child.props;
        if (child.type === Fragment) return menuItems(p.children, disabled);
        if (child.type === 'optgroup')
            return (
                <Menu.Group>
                    <Menu.Label className="dory-select-label">{p.label}</Menu.Label>
                    {menuItems(p.children, disabled || p.disabled)}
                </Menu.Group>
            );
        if (child.type !== 'option') return null;
        const value = String(p.value ?? Children.toArray(p.children).join(''));
        return (
            <Menu.Item className="dory-select-item" data-slot="select-item" value={'v:' + value} disabled={disabled || p.disabled} title={p.title}>
                <Menu.ItemText>{p.label ?? p.children}</Menu.ItemText>
                <Menu.ItemIndicator>
                    <Check size={16} />
                </Menu.ItemIndicator>
            </Menu.Item>
        );
    });
}

type SelectProps = ComponentProps<'select'> & { onValueChange?: (value: string) => void };
export function Select({ onValueChange, children, className = '', ...props }: SelectProps) {
    const { value, defaultValue, onChange, disabled, required, name, form, id, title, autoFocus, style, tabIndex } = props;
    const native = useRef<HTMLSelectElement>(null);
    if (props.multiple || (props.size ?? 0) > 1)
        return (
            <select {...props} className={`dory-input ${className}`}>
                {children}
            </select>
        );
    return (
        <Menu.Root
            value={value === undefined ? undefined : 'v:' + value}
            defaultValue={defaultValue === undefined ? undefined : 'v:' + defaultValue}
            disabled={disabled}
            required={required}
            onValueChange={key => {
                const next = key.slice(2);
                onValueChange?.(next);
                if (native.current) {
                    native.current.value = next;
                    native.current.dispatchEvent(new Event('change', { bubbles: true }));
                }
            }}
        >
            <Menu.Trigger
                id={id}
                data-slot="select-trigger"
                data-value={value}
                className={`dory-select ${className}`}
                autoFocus={autoFocus}
                style={style}
                title={title}
                tabIndex={tabIndex}
                aria-label={props['aria-label']}
                aria-labelledby={props['aria-labelledby']}
                aria-describedby={props['aria-describedby']}
                aria-invalid={props['aria-invalid']}
            >
                <Menu.Value />
                <Menu.Icon asChild>
                    <ChevronDown size={16} />
                </Menu.Icon>
            </Menu.Trigger>
            <Menu.Portal>
                <Menu.Content position="popper" align="start" sideOffset={4} collisionPadding={6} data-slot="select-content" className="dory-select-menu">
                    <Menu.Viewport className="dory-select-items">{menuItems(children)}</Menu.Viewport>
                </Menu.Content>
            </Menu.Portal>
            {/* Existing SDK callers expect a real HTMLSelectElement change event and unencoded form values. */}
            {(onChange || name) && (
                <select
                    hidden
                    aria-hidden="true"
                    tabIndex={-1}
                    ref={native}
                    name={name}
                    form={form}
                    disabled={disabled}
                    value={value}
                    defaultValue={defaultValue}
                    onChange={onChange ?? (() => {})}
                >
                    {children}
                </select>
            )}
        </Menu.Root>
    );
}

export function Loading({ children, delay = 300, inline = false, className = '' }: { children?: ReactNode; delay?: number; inline?: boolean; className?: string }) {
    const text = useUiMessages();
    const [visible, show] = useState(delay <= 0);
    useEffect(() => {
        if (delay <= 0) return;
        const timer = setTimeout(() => show(true), delay);
        return () => clearTimeout(timer);
    }, [delay]);
    return (
        <span role="status" className={`${inline ? 'dory-loading-inline' : 'dory-status'} ${className}`} data-visible={visible}>
            <LoaderCircle aria-hidden="true" size={16} className="dory-spinner" />
            {children ?? text.loading}
        </span>
    );
}

export function Dialog({
    title,
    onClose,
    closeLabel,
    children,
    className = '',
}: {
    title: string;
    onClose: () => void;
    closeLabel: string;
    children: ReactNode;
    className?: string;
}) {
    return (
        <Modal.Root
            open
            onOpenChange={open => {
                if (!open) onClose();
            }}
        >
            <Modal.Portal>
                <Modal.Overlay className="dory-dialog-overlay" />
                <Modal.Content aria-describedby={undefined} className={`dory-dialog ${className}`}>
                    <div className="dory-dialog-header">
                        <Modal.Title>{title}</Modal.Title>
                        <Modal.Close asChild>
                            <Button size="icon" variant="ghost" aria-label={closeLabel}>
                                <X size={16} />
                            </Button>
                        </Modal.Close>
                    </div>
                    <div className="dory-dialog-body">{children}</div>
                </Modal.Content>
            </Modal.Portal>
        </Modal.Root>
    );
}

/** Model IDs remain opaque. A mismatched embedding dimension is never selectable. */
export function ModelSelect({
    models,
    purpose,
    dimensions,
    placeholder,
    ...props
}: Omit<SelectProps, 'children' | 'multiple'> & {
    models: readonly RetrievalModel[];
    purpose?: RetrievalModel['purpose'];
    dimensions?: number;
    placeholder?: string;
}) {
    const choices = models.filter(model => !purpose || purpose === model.purpose);
    return (
        <Select {...props} disabled={props.disabled || !choices.length}>
            {placeholder !== undefined && <option value="">{placeholder}</option>}
            {choices.map(model => (
                <option key={model.id} value={model.id} disabled={model.purpose === 'embedding' && !!dimensions && !!model.dimensions && dimensions !== model.dimensions}>
                    {model.provider} · {model.name}
                    {model.dimensions ? ' · ' + model.dimensions + 'D' : ''}
                </option>
            ))}
        </Select>
    );
}
