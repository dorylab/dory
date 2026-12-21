/** Process guidance only. It has no metric definition to disambiguate. */
export const defaultKnowledgeRules = [
    '- 分析指标时优先查阅本知识库 Markdown 文档中的口径。如果多个口径都适用且会影响结论，先向用户确认。',
    '- 编写 SQL 前先查找相关的已验证查询，复用时核对数据源、时间范围和筛选条件。',
].join('\n');

export function isDefaultKnowledgeRules(text: string) {
    return text.trim().replaceAll('\r\n', '\n') === defaultKnowledgeRules;
}
