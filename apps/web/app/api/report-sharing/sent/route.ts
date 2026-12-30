import type { NextRequest } from 'next/server';
import { sentHttp } from '@/lib/server/report-sharing/hosting';

export function GET(req: NextRequest) {
    return sentHttp(req);
}
