export function fallbackNames(name: string, id: string) {
    // Bound contention and keep the 128-character limit without splitting a surrogate pair.
    const suffixes = ['2', '3', '4', '5', '6', '7', '8', '9', '10', id.slice(-8)];
    return suffixes.map(number => {
        const suffix = ` (${number})`;
        const base = name
            .slice(0, 128 - suffix.length)
            .replace(/[\uD800-\uDBFF]$/, '')
            .trimEnd();
        return base + suffix;
    });
}
