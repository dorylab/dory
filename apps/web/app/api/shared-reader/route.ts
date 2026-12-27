import type { NextRequest } from 'next/server';
import { sharedReaderHttp } from '@/lib/server/shared-reader';

export function GET(req: NextRequest) {
    return sharedReaderHttp(req);
}
