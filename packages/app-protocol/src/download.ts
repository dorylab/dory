// Browser host only. Sandboxed guests never receive download permission or a filesystem path.
const labels: Record<string, string> = {
    en: 'Save this file from the app?',
    zh: '要保存此应用生成的文件吗？',
    ja: 'アプリが作成したファイルを保存しますか？',
    es: '¿Guardar este archivo de la aplicación?',
};

export function saveTextDownload(value: unknown, locale: string): void {
    if (!value || typeof value !== 'object' || !('filename' in value) || !('content' in value)) throw Error('INVALID_REQUEST');
    const { filename, content } = value;
    if (typeof filename !== 'string' || filename.length > 120 || !/^[\p{L}\p{N}_-][\p{L}\p{N}_ .()-]*\.(jsonl?|csv|txt)$/u.test(filename) || typeof content !== 'string')
        throw Error('INVALID_REQUEST');
    const file = new Blob([content], { type: 'text/plain;charset=utf-8' });
    if (file.size > 4 * 1024 * 1024) throw Error('MESSAGE_TOO_LARGE');
    const lang = locale.toLowerCase().split('-')[0];
    if (!window.confirm((Object.hasOwn(labels, lang) ? labels[lang] : labels.en) + '\n' + filename + ' (' + Math.ceil(file.size / 1024) + ' KiB)')) throw Error('CANCELLED');
    const link = document.createElement('a');
    link.download = filename;
    link.href = URL.createObjectURL(file);
    try {
        link.click();
    } finally {
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    }
}
