import { runtimeProtocol, runtimeSecretHeader, usagePrivacyVersion } from '@dory/shared/utils/local-runtime';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

export function GET(req: Request) {
    const runtimeSecret = process.env.DORY_LOCAL_RUNTIME_SECRET;
    if (runtimeSecret && req.headers.get(runtimeSecretHeader) === runtimeSecret) {
        return NextResponse.json({
            ok: true,
            service: 'dory',
            protocolVersion: runtimeProtocol,
            aiUsagePrivacy: usagePrivacyVersion,
            pid: process.pid,
        });
    }

    return NextResponse.json({
        ok: true,
        service: 'dory',
    });
}
