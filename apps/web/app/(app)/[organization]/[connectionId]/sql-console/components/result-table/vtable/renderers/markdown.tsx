import { marked, type Token, type Tokens } from 'marked';
import { Fragment, type ReactNode } from 'react';

// Render only known Markdown nodes. Never mount HTML, embeds or image URLs from a result.
function render(tokens: Token[] = []): ReactNode {
    return tokens.map((token, i) => <Fragment key={i}>{node(token)}</Fragment>);
}

function node(token: Token): ReactNode {
    switch (token.type) {
        case 'heading':
            return <h3 className={token.depth === 1 ? 'text-xl font-semibold' : 'text-base font-semibold'}>{render(token.tokens)}</h3>;
        case 'paragraph':
            return <p>{render(token.tokens)}</p>;
        case 'strong':
            return <strong>{render(token.tokens)}</strong>;
        case 'em':
            return <em>{render(token.tokens)}</em>;
        case 'del':
            return <del>{render(token.tokens)}</del>;
        case 'blockquote':
            return <blockquote className="border-l-2 pl-3 text-muted-foreground">{render(token.tokens)}</blockquote>;
        case 'code':
            return (
                <pre className="overflow-auto rounded bg-muted p-2">
                    <code>{token.text}</code>
                </pre>
            );
        case 'codespan':
            return <code className="rounded bg-muted px-1">{token.text}</code>;
        case 'list':
            return token.ordered ? <ol className="list-decimal pl-5">{render(token.items)}</ol> : <ul className="list-disc pl-5">{render(token.items)}</ul>;
        case 'list_item':
            return <li>{render(token.tokens)}</li>;
        case 'checkbox':
            return token.checked ? '☑ ' : '☐ ';
        case 'table':
            return (
                <div className="overflow-auto">
                    <table>
                        <thead>
                            <tr>
                                {token.header.map((c: Tokens.TableCell, i: number) => (
                                    <th className="border p-1" key={i}>
                                        {render(c.tokens)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {token.rows.map((row: Tokens.TableCell[], i: number) => (
                                <tr key={i}>
                                    {row.map((c, j) => (
                                        <td className="border p-1" key={j}>
                                            {render(c.tokens)}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );
        case 'image':
            return token.text;
        case 'link':
            return /^https?:\/\//i.test(token.href) ? (
                <a className="underline" href={token.href} rel="noreferrer noopener" target="_blank">
                    {render(token.tokens)}
                </a>
            ) : (
                render(token.tokens)
            );
        case 'br':
            return <br />;
        case 'hr':
            return <hr />;
        case 'def':
        case 'space':
            return null;
        case 'text':
            return token.tokens ? render(token.tokens) : token.text;
        default:
            return token.raw;
    }
}

export default function MarkdownPreview({ text }: { text: string }) {
    let content: ReactNode;
    try {
        content = render(marked.lexer(text));
    } catch {
        return <pre className="whitespace-pre-wrap">{text}</pre>;
    }
    return <article className="space-y-3 break-words">{content}</article>;
}
