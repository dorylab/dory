import type { AnalyticDialect } from './index.ts';

const reserved = new Set(
    'WITH AS SELECT DISTINCT FROM INNER LEFT RIGHT FULL OUTER CROSS JOIN ON WHERE GROUP BY HAVING ORDER LIMIT OFFSET ASC DESC OVER PARTITION AND OR IS NOT NULL TRUE FALSE FOR INTO UNION INTERSECT EXCEPT WINDOW FETCH LOCK RETURNING UPDATE DELETE INSERT MERGE REPLACE OUTFILE DUMPFILE PROCEDURE'.split(
        ' ',
    ),
);
const aggregates = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']);
const rankings = new Set(['ROW_NUMBER', 'RANK', 'DENSE_RANK']);

// Parse only the supported subset. Never pass a trailing token, comment, arbitrary
// call, or unexamined CTE body down to the shared database connection.
export function analyticRead(sql: string, dialect: AnalyticDialect): boolean {
    if (sql.length > 32768) return false;
    const lex = /[ \t\r\n]+|"(?:[^"\\\x00-\x1f]|"")+"|`(?:[^`\\\x00-\x1f]|``)+`|'(?:[^'\\\x00-\x1f]|'')*'|[A-Za-z_][A-Za-z_0-9]*|\d+(?:\.\d+)?|<>|!=|<=|>=|[.,;()*<>=]/gy;
    const tokens: string[] = [];
    while (lex.lastIndex < sql.length) {
        const token = lex.exec(sql)?.[0];
        if (!token || (token.startsWith('`') && dialect !== 'mysql') || (token.startsWith('"') && dialect === 'mysql')) return false;
        if (token.trim()) tokens.push(token);
    }
    let i = 0;
    const peek = () => tokens[i]?.toUpperCase() ?? '';
    function take(...options: string[]) {
        if (!options.includes(peek())) return false;
        i++;
        return true;
    }
    function identifier() {
        if (!/^[A-Z_"`]/.test(peek()) || reserved.has(peek())) return false;
        i++;
        return true;
    }
    function name(star = false) {
        if (!identifier()) return false;
        for (let n = 1; n < 4 && take('.'); n++) {
            if (star && take('*')) return true;
            if (!identifier()) return false;
        }
        return true;
    }
    function list(item: () => boolean) {
        do {
            if (!item()) return false;
        } while (take(','));
        return true;
    }
    function order() {
        if (!take('ORDER')) return true;
        return (
            take('BY') &&
            list(() => {
                if (!value(false)) return false;
                take('ASC', 'DESC');
                return true;
            })
        );
    }
    function window() {
        if (!take('(')) return false;
        if (take('PARTITION') && (!take('BY') || !list(() => name()))) return false;
        return order() && take(')');
    }
    function value(allowWindow: boolean): boolean {
        if (/^['0-9]/.test(peek())) {
            i++;
            return true;
        }
        if (take('NULL', 'TRUE', 'FALSE')) return true;
        const fn = peek();
        if (tokens[i + 1] === '(' && (aggregates.has(fn) || rankings.has(fn))) {
            i += 2;
            if (rankings.has(fn)) return allowWindow && take(')') && take('OVER') && window();
            if (!(fn === 'COUNT' && take('*'))) {
                take('DISTINCT');
                if (!name()) return false;
            }
            return take(')') && (!allowWindow || !take('OVER') || window());
        }
        return name(allowWindow);
    }
    function predicate() {
        do {
            if (!value(false)) return false;
            if (take('IS')) {
                take('NOT');
                if (!take('NULL')) return false;
            } else if (!take('=', '<>', '!=', '<', '>', '<=', '>=') || !value(false)) return false;
        } while (take('AND', 'OR'));
        return true;
    }
    function alias() {
        if (take('AS')) return identifier();
        if (!reserved.has(peek()) && /^[A-Z_"`]/.test(peek())) return identifier();
        return true;
    }
    function from() {
        if (!name() || !alias()) return false;
        while (['JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS'].includes(peek())) {
            const cross = take('CROSS');
            if (!cross && !take('INNER') && take('LEFT', 'RIGHT', 'FULL')) take('OUTER');
            if (!take('JOIN') || !name() || !alias()) return false;
            if (!cross && (!take('ON') || !predicate())) return false;
        }
        return true;
    }
    function integer() {
        if (!/^\d+$/.test(peek())) return false;
        i++;
        return true;
    }
    function query(depth: number): boolean {
        if (depth > 12) return false;
        if (take('WITH') && !list(() => identifier() && take('AS') && take('(') && query(depth + 1) && take(')'))) return false;
        if (!take('SELECT')) return false;
        take('DISTINCT');
        if (!list(() => take('*') || (value(true) && alias()))) return false;
        if (take('FROM') && !from()) return false;
        if (take('WHERE') && !predicate()) return false;
        if (take('GROUP') && (!take('BY') || !list(() => name()))) return false;
        if (take('HAVING') && !predicate()) return false;
        if (!order()) return false;
        if (dialect === 'trino' || dialect === 'presto') {
            if (take('OFFSET')) {
                if (!integer()) return false;
                take('ROWS');
            }
            return !take('LIMIT') || integer();
        }
        if (take('LIMIT') && !integer()) return false;
        if (take('OFFSET') && !integer()) return false;
        return true;
    }
    if (take('SHOW')) {
        if (!take('TABLES', 'DATABASES')) return false;
    } else if (take('DESCRIBE', 'DESC')) {
        take('TABLE');
        if (!name()) return false;
    } else if (!query(0)) return false;
    take(';');
    return i === tokens.length;
}
