// Server switches leave existing revisions and manual editing intact.
export const memoryFeatures = {
    get context() {
        return process.env.DORY_MEMORY_CONTEXT !== 'false';
    },
    get sql() {
        return process.env.DORY_MEMORY_SQL_HINTS !== 'false';
    },
    get chat() {
        return process.env.DORY_MEMORY_CHAT_HINTS !== 'false';
    },
    get learning() {
        return process.env.DORY_MEMORY_LEARNING !== 'false';
    },
};
