type AppQueryErrorCode = 'APP_EXPRESSION_UNSUPPORTED' | 'APP_QUERY_TOO_LARGE' | 'APP_INVALID_MAPPING';

// These messages are safe for the sandbox. Never copy an engine error, the
// rendered query, or connection details into them.
export class AppQueryError extends Error {
    constructor(
        message: string,
        readonly code: AppQueryErrorCode = 'APP_INVALID_MAPPING',
        options?: ErrorOptions,
    ) {
        super(message, options);
        this.name = 'AppQueryError';
    }
}
