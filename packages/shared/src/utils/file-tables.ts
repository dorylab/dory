export function normalizeIdentifier(value: string, fallback = 'relation') {
    const normalized = value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .replace(/_+/g, '_');
    const withFallback = normalized || fallback;
    return /^[a-z_]/.test(withFallback) ? withFallback : `_${withFallback}`;
}

export function uniqueName(base: string, used: Set<string>) {
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
        candidate = `${base}_${suffix}`;
        suffix += 1;
    }
    used.add(candidate);
    return candidate;
}
