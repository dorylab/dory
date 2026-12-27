import type { NextRequest } from 'next/server';
import { reportEditReviewHttp } from '@/lib/server/report-edit-review';

type Context = { params: Promise<{ documentId: string }> };

export async function GET(req: NextRequest, context: Context) {
    return reportEditReviewHttp(req, (await context.params).documentId);
}

export async function PATCH(req: NextRequest, context: Context) {
    return reportEditReviewHttp(req, (await context.params).documentId);
}
