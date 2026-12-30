export const fileFormats = [
    { id: 'csv', label: 'CSV', extensions: ['csv'] },
    { id: 'parquet', label: 'Parquet', extensions: ['parquet'] },
    { id: 'excel', label: 'Excel', extensions: ['xlsx', 'xlsm'] },
    { id: 'json', label: 'JSON', extensions: ['json', 'jsonl', 'ndjson'] },
    { id: 'tsv', label: 'TSV', extensions: ['tsv'] },
] as const;

export const supportedExtensions = fileFormats.flatMap(item => [...item.extensions]);

export type FileFormat = (typeof fileFormats)[number];

export function matchesFormat(format: FileFormat, name: string) {
    return format.extensions.some(extension => name.toLowerCase().endsWith('.' + extension));
}

export function fileAccept(format?: FileFormat) {
    return (format ? format.extensions : supportedExtensions).map(ext => '.' + ext).join(',');
}
