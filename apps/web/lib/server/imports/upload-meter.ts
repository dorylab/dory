import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';

export class HashAndLimitTransform extends Transform {
    private readonly hash = createHash('sha256');
    bytes = 0;
    private finalized = false;

    constructor(private readonly maxBytes: number) {
        super();
    }

    override _transform(chunk: Buffer | string, encoding: BufferEncoding, callback: (error?: Error | null, data?: Buffer) => void) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
        this.bytes += buffer.length;
        if (this.bytes > this.maxBytes) {
            callback(new Error('IMPORT_FILE_TOO_LARGE'));
            return;
        }
        this.hash.update(buffer);
        callback(null, buffer);
    }

    digest() {
        if (this.finalized) throw new Error('Upload hash was already finalized');
        this.finalized = true;
        return this.hash.digest('hex');
    }
}
