export type MysqlFamilyConnectionType = 'mysql' | 'mariadb' | 'doris' | 'starrocks';

export function isMysqlFamilyConnectionType(value?: string | null): value is MysqlFamilyConnectionType {
    return value === 'mysql' || value === 'mariadb' || value === 'doris' || value === 'starrocks';
}

export function defaultMysqlPort(type?: string | null): number {
    return type === 'doris' || type === 'starrocks' ? 9030 : 3306;
}
