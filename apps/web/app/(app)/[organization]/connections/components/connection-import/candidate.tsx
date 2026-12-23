import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Input } from '@/registry/new-york-v4/ui/input';
import type { CandidatePreview, ImportEdits, ImportFileField } from '@dory/shared/types/connection-import';
import { isLocal, names, type ReviewRow, type Choice } from './preview';

function summary(item: CandidatePreview) {
    if (isLocal(item.type)) return item.path;
    return [
        item.driver,
        (item.username ? item.username + '@' : '') + item.host + ':' + item.port,
        item.database,
        item.ssh ? 'SSH ' + item.ssh.username + '@' + item.ssh.host + ':' + item.ssh.port : '',
        'TLS ' + item.tls.mode,
    ]
        .filter(Boolean)
        .join(' · ');
}
function settings(item: CandidatePreview) {
    return [
        item.ssh?.authMethod,
        item.ssh?.privateKeyPath,
        item.tls.caCertificatePath,
        item.tls.clientCertificatePath,
        item.tls.clientPrivateKeyPath,
        item.tls.serverName,
        item.tls.ciphers,
        item.tls.minVersion && 'min=' + item.tls.minVersion,
        item.tls.maxVersion && 'max=' + item.tls.maxVersion,
        ...Object.entries(item.options).map(([key, value]) => key + '=' + value),
    ]
        .filter(Boolean)
        .join(' · ');
}

export function Candidate({
    row,
    change,
    selectFile,
    include,
}: {
    include: boolean;
    row: ReviewRow;
    change: (choice: Choice) => void;
    selectFile: (field: ImportFileField) => void;
}) {
    const t = useTranslations('Connections.Import');
    const [expanded, setExpanded] = useState(false);
    const editorId = useId();
    const { item, reason, conflict, duplicate, selected, group, name } = row;
    const editable = !item.issue;
    const status =
        reason === 'required' && !item.username.trim() && !isLocal(item.type)
            ? 'usernameMissing'
            : (reason ?? (conflict ? 'conflict' : duplicate ? 'duplicate' : name !== item.name ? 'renamed' : 'available'));
    const unchanged = Object.keys(row.decision.edits).every(key => key === 'name');
    const password = (field: 'password' | 'sshPassword' | 'passphrase' | 'tlsPassphrase') =>
        include && (
            <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
                {t(field)}
                <Input
                    type="password"
                    autoComplete="new-password"
                    className="h-8 text-foreground"
                    maxLength={8192}
                    key={[item.id, item.host, item.port, item.username, item.database, item.ssh?.host, item.ssh?.port, item.ssh?.username].join(':')}
                    name={item.id + '-' + field}
                />
            </label>
        );
    const field = (key: keyof ImportEdits, value: string | number) => {
        const numeric = key === 'port' || key === 'sshPort';
        return (
            <label key={key} className="grid min-w-0 gap-1 text-xs text-muted-foreground">
                {t(key)}
                <Input
                    className="h-8 text-foreground"
                    type={numeric ? 'number' : 'text'}
                    value={numeric && !value ? '' : value}
                    onChange={event => change({ edits: { [key]: numeric ? Number(event.target.value) : event.target.value }, checked: undefined })}
                />
            </label>
        );
    };
    return (
        <div className="flex gap-3 p-3">
            <Checkbox className="mt-1" aria-label={name || item.name} checked={selected} disabled={!!reason} onCheckedChange={v => change({ checked: v === true })} />
            <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <div className="min-w-0 flex-[1_1_14rem]">
                        <div className="font-medium [overflow-wrap:anywhere]">{name || item.name}</div>
                        <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{summary(item)}</p>
                    </div>
                    <span className={item.issue || conflict ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{t(status)}</span>
                    {editable && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="gap-1 px-2 text-xs text-primary"
                            aria-controls={editorId}
                            aria-expanded={expanded}
                            onClick={() => setExpanded(open => !open)}
                        >
                            {t('edit')}
                            <ChevronDown className={expanded ? 'rotate-180' : undefined} />
                        </Button>
                    )}
                </div>
                {include && unchanged && (item.dbeaverAuth === 'preconfigured' || item.dbeaverAuth === 'selectedFile') && (
                    <p className="text-xs text-muted-foreground">{t(item.dbeaverAuth === 'selectedFile' ? 'dbeaverFile' : 'dbeaverChooseFile')}</p>
                )}
                {conflict && group[0]?.id === item.id && (
                    <div className="mt-2 flex flex-wrap gap-2 rounded-md bg-muted/50 p-2">
                        {group.map(peer => (
                            <div key={peer.id} className="min-w-40 flex-1 break-all text-xs">
                                <strong>
                                    {names[peer.source]} · {peer.name}
                                </strong>
                                <div>{summary(peer)}</div>
                                <div>{settings(peer)}</div>
                            </div>
                        ))}
                    </div>
                )}
                {editable && (
                    <div id={editorId} hidden={!expanded} className="rounded-md bg-muted/50 p-3 text-xs">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            {field('name', item.name)}
                            {!isLocal(item.type) && (
                                <>
                                    {field('username', item.username)}
                                    {field('host', item.host)}
                                    {field('port', item.port)}
                                    {field('database', item.database)}
                                    {password('password')}
                                    {item.tls.clientPrivateKeyPath && password('tlsPassphrase')}
                                </>
                            )}
                            {item.ssh && (
                                <>
                                    {field('sshHost', item.ssh.host)}
                                    {field('sshPort', item.ssh.port)}
                                    {field('sshUsername', item.ssh.username)}
                                    {password(item.ssh.authMethod === 'private_key' ? 'passphrase' : 'sshPassword')}
                                </>
                            )}
                        </div>
                        <p className="mt-2 break-all text-muted-foreground empty:hidden">{settings(item)}</p>
                    </div>
                )}
                {editable &&
                    item.requiredFiles.map(key => (
                        <div key={key} className="flex flex-wrap items-center gap-2 py-1">
                            <Button type="button" size="sm" variant="outline" onClick={() => selectFile(key)}>
                                {t(key)}
                            </Button>
                            {key !== 'path' && <span className="text-xs break-all text-muted-foreground">{key === 'privateKey' ? item.ssh?.privateKeyPath : item.tls[key]}</span>}
                        </div>
                    ))}
            </div>
        </div>
    );
}
