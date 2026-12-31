// Server switches leave existing revisions and manual editing intact.
export const memoryFeatures = {
    get candidates() {
        return process.env.DORY_MEMORY_CANDIDATES !== 'false';
    },
    get reminders() {
        return process.env.DORY_MEMORY_REMINDERS !== 'false';
    },
    get preferences() {
        return process.env.DORY_AGENT_PREFERENCES !== 'false';
    },
    get merge() {
        return process.env.DORY_MEMORY_MERGE !== 'false';
    },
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
