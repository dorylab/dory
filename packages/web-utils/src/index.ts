import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

type StateClassName<State> = (state: State) => string | undefined;

export function cn(...inputs: ClassValue[]): string;
export function cn<State>(...inputs: (ClassValue | StateClassName<State>)[]): (state: State) => string;
export function cn<State>(...inputs: (ClassValue | StateClassName<State>)[]) {
    // Base UI resolves stateful classes at render time. Merge after resolving so overrides keep their precedence.
    if (inputs.some(input => typeof input === 'function')) {
        return (state: State) => twMerge(clsx(inputs.map(input => (typeof input === 'function' ? input(state) : input))));
    }
    return twMerge(clsx(inputs));
}

export function absoluteUrl(path: string) {
    return `${process.env.NEXT_PUBLIC_APP_URL}${path}`;
}

export const fetcher = async (url: string) => {
    const res = await fetch(url);

    // If status is not in 200-299,
    // still try to parse and throw.
    if (!res.ok) {
        const error = new Error('An error occurred while fetching the data.');
        // Attach extra info to the error object.
        // error.info = await res.json();
        // error.status = res.status;
        throw error;
    }

    return res.json();
};
