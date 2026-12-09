import { useMemo } from 'react';
import type { PhrasingContent } from 'mdast';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

import { WorkAnswerMarkdown } from '@/components/work-documents/work-answer-markdown';
import { Suggestion } from '@/components/ai-elements/suggestion';

const parser = unified().use(remarkParse);
const choiceHeading = /下一步|后续建议|直接选择|请选择|next steps?\b|follow[- ]up (?:questions?|options?)\b|choose (?:one|an option)\b|次のステップ|次のアクション|próximos pasos/i;

// Keep links, images and other rich Markdown intact instead of turning them into chat actions.
function choiceText(nodes: PhrasingContent[]): string | null {
    let text = '';
    for (const node of nodes) {
        if (node.type === 'text' || node.type === 'inlineCode') text += node.value;
        else if (node.type === 'strong' || node.type === 'emphasis') {
            const nested = choiceText(node.children);
            if (nested === null) return null;
            text += nested;
        } else return null;
    }
    return text;
}

function choicePrompt(label: string): string {
    const question = label
        .replace(/^(?:\p{Extended_Pictographic}[\uFE0F\u200D\p{Emoji_Modifier}]*\s*)+/u, '')
        .replace(/([?？])\s*(?:→|->|—)\s*[\s\S]+$/, '$1')
        .trim();
    // Turn an invitation addressed to the reader into their request.
    if (/^(?:您|你)?(?:想|需要)/.test(question) && /[?？]$/.test(question)) {
        return '我' + question.replace(/^[您你]/, '').replace(/(?:吗|么)?[?？]$/, '。');
    }
    return question || label;
}

function splitChoices(text: string) {
    const parts: Array<string | string[]> = [];
    if (!choiceHeading.test(text)) return [text];
    const { children } = parser.parse(text);
    let offset = 0;
    for (const [index, list] of children.entries()) {
        if (list.type !== 'list' || !list.position) continue;
        const heading = children[index - 1];
        if (heading?.type !== 'heading' && heading?.type !== 'paragraph') continue;
        const label = choiceText(heading.children);
        if (!label || label.length > 120 || !choiceHeading.test(label)) continue;
        const choices = list.children.map(item => (item.children.length === 1 && item.children[0].type === 'paragraph' ? choiceText(item.children[0].children)?.trim() : null));
        if (!choices.every((choice): choice is string => Boolean(choice))) continue;
        parts.push(text.slice(offset, list.position.start.offset), choices);
        offset = list.position.end.offset!;
    }
    parts.push(text.slice(offset));
    return parts;
}

export function ChatAnswer({ text, onSelect, disabled }: { text: string; onSelect: (text: string) => void; disabled: boolean }) {
    const parts = useMemo(() => splitChoices(text), [text]);
    return parts.map((part, index) =>
        typeof part === 'string' ? (
            part.trim() && <WorkAnswerMarkdown key={index}>{part}</WorkAnswerMarkdown>
        ) : (
            <ul key={index} className="my-3 flex flex-col items-start gap-2">
                {part.map((choice, choiceIndex) => (
                    <li key={choiceIndex} className="max-w-full">
                        <Suggestion
                            className="h-auto max-w-full whitespace-normal rounded-md py-2 text-left"
                            suggestion={choicePrompt(choice)}
                            onClick={onSelect}
                            disabled={disabled}
                        >
                            {choice}
                        </Suggestion>
                    </li>
                ))}
            </ul>
        ),
    );
}
