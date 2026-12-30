import type { NextRequest } from 'next/server';
import { recipientHttp } from '@/lib/server/report-sharing/hosting';

export function POST(req: NextRequest) {
    return recipientHttp(req);
}
