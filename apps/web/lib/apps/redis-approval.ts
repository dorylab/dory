export function redisStudio(id: string) {
    return id === 'dory.redis-studio' || id === 'local.redis-studio';
}

export function requiresRedisApproval(batch: { database: string; steps: { kind: string }[] }) {
    return redisStudio(batch.database) && batch.steps.length === 1 && batch.steps[0].kind === 'plugin';
}
