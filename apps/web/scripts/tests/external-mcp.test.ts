import assert from 'node:assert/strict';
import test from 'node:test';
import { isPublicMcpAddress, metadataTransport, normalizeMcpEndpoint } from '../../lib/server/external-mcp';

test('accepts only a credential-free HTTPS endpoint on the standard port', () => {
    assert.equal(normalizeMcpEndpoint('https://api.githubcopilot.com/mcp/readonly'), 'https://api.githubcopilot.com/mcp/readonly');
    for (const url of [
        'http://example.com/mcp',
        'https://user@host.example/mcp',
        'https://host.example/mcp?',
        'https://host.example/mcp#',
        'https://host.example:8443/mcp',
        'https://127.0.0.1/mcp',
        'https://[::1]/mcp',
        'https://host.example\\mcp',
    ]) {
        assert.equal(normalizeMcpEndpoint(url), null, url);
    }
});

test('rejects non-public IPv4 and IPv6 ranges', () => {
    for (const address of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '192.168.0.1', '100.64.0.3', '::1', '::ffff:8.8.8.8', 'fc00::1', '2001:db8::1']) {
        assert.equal(isPublicMcpAddress(address), false, address);
    }
    assert.equal(isPublicMcpAddress('8.8.8.8'), true);
    assert.equal(isPublicMcpAddress('2606:4700::1111'), true);
});

test('the metadata transport rejects other destinations and tool execution before sending HTTP', async () => {
    const endpoint = 'https://example.com/mcp';
    const send = metadataTransport(endpoint, '8.8.8.8', AbortSignal.timeout(1000));
    assert.ok(send);
    await assert.rejects(() => send(endpoint + '/other'), /request denied/);
    await assert.rejects(() => send(endpoint, { method: 'POST', body: JSON.stringify({ method: 'tools/call' }) }), /Only MCP metadata requests/);
});
