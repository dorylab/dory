import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { detectConnectionUrl, getConnectionUrlPlaceholder } from '../forms/connection/drivers/connection-url';

interface Props {
    onClose: () => void;
    onParsed: (parsed: NonNullable<ReturnType<typeof detectConnectionUrl>>) => void;
}

export function ImportUrlDialog({ onClose, onParsed }: Props) {
    const t = useTranslations('Connections');
    const [invalid, setInvalid] = useState(false);

    return (
        <Dialog
            open
            onOpenChange={next => {
                if (!next) onClose();
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t('Import.url')}</DialogTitle>
                    <DialogDescription>{t('ConnectionContent.Connection URL Help')}</DialogDescription>
                </DialogHeader>
                <form
                    className="space-y-4"
                    onSubmit={event => {
                        event.preventDefault();
                        const value = new FormData(event.currentTarget).get('url');
                        const parsed = typeof value === 'string' && detectConnectionUrl(value);
                        if (parsed) onParsed(parsed);
                        else setInvalid(true);
                    }}
                >
                    <Input
                        name="url"
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        required
                        aria-label={t('ConnectionContent.Connection URL')}
                        placeholder={getConnectionUrlPlaceholder('postgres')}
                        aria-invalid={invalid}
                        onChange={() => setInvalid(false)}
                    />
                    {invalid && (
                        <p role="alert" className="text-sm text-destructive">
                            {t('ConnectionContent.Invalid Connection URL')}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={onClose}>
                            {t('Cancel')}
                        </Button>
                        <Button type="submit">{t('Import.continue')}</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
