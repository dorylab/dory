import { crc32 } from 'node:zlib';

export const MAX_ICON_BYTES = 32 * 1024;
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'); // PNG signature and 13-byte IHDR

// Check the framing of static PNGs without decoding pixels in the main process.
// An unusable optional logo should not prevent activation of a verified driver.
export function iconDataUrl(data: Buffer): string | undefined {
    if (data.length < 33 || data.length > MAX_ICON_BYTES || !data.subarray(0, pngHeader.length).equals(pngHeader)) return;
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    if (!width || !height || width > 256 || height > 256) return;

    let hasPixels = false;
    for (let offset = 8; offset + 12 <= data.length; ) {
        const size = data.readUInt32BE(offset);
        const end = offset + 8 + size;
        if (end + 4 > data.length || crc32(data.subarray(offset + 4, end)) !== data.readUInt32BE(end)) return;
        const type = data.toString('latin1', offset + 4, offset + 8);
        if (type === 'acTL' || (type === 'IHDR' && offset !== 8)) return;
        if (type === 'IDAT' && size > 0) hasPixels = true;
        if (type === 'IEND') {
            if (hasPixels && !size && end + 4 === data.length) return 'data:image/png;base64,' + data.toString('base64');
            return;
        }
        offset = end + 4;
    }
}
