'use client';

import { useCallback, useState } from 'react';

export function useControllableValue<T>(value: T | undefined, defaultValue: T, onChange?: (value: T) => void) {
    const [localValue, setLocalValue] = useState(() => defaultValue);
    const controlled = value !== undefined;
    const currentValue = controlled ? value : localValue;

    const setValue = useCallback(
        (nextValue: T) => {
            if (Object.is(nextValue, currentValue)) return;
            if (!controlled) setLocalValue(() => nextValue);
            onChange?.(nextValue);
        },
        [controlled, currentValue, onChange],
    );

    return [currentValue, setValue] as const;
}
