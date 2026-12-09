// Error responses need the request id so an MCP client can settle its pending call.
// Limit the body inspected for correlation after authorization has already failed.
async function readRequestId(request: Request): Promise<string | number | null> {
    const limit = 1024 * 1024;
    if (!request.body || Number(request.headers.get('content-length')) > limit) return null;

    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > limit) {
                await reader.cancel();
                return null;
            }
            chunks.push(value);
        }
        const id: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))?.id;
        return typeof id === 'string' || typeof id === 'number' ? id : null;
    } catch {
        return null;
    } finally {
        reader.releaseLock();
    }
}

export async function mcpAuthErrorResponse(request: Request, status: number, message: string): Promise<Response> {
    return Response.json(
        {
            jsonrpc: '2.0',
            id: await readRequestId(request),
            error: { code: status === 401 ? -32001 : -32000, message },
        },
        { status },
    );
}
