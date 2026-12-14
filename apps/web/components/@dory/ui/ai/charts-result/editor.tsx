'use client';

import { useMemo } from 'react';
import type { ChartPresentation, ChartResultPart } from '@dory/shared/types/chat-chart';
import { chartNumber, chartPresentation, validateChartPresentation } from '@dory/shared/utils/chat-chart';
import { ChartEditorDialog } from '@/components/charts/chart-editor-dialog';
import { ChartResultCard } from './index';

export function ChartEditor({ result, onClose, onSave }: { result: ChartResultPart; onClose: () => void; onSave: (presentation: ChartPresentation | null) => Promise<void> }) {
    const columns = useMemo(() => [...new Set(result.data.flatMap(row => Object.keys(row)))].filter(Boolean), [result.data]);
    const numeric = useMemo(() => columns.filter(key => result.data.some(row => chartNumber(row[key]) !== null)), [columns, result.data]);
    return (
        <ChartEditorDialog
            initial={chartPresentation(result)}
            columns={columns}
            numericColumns={numeric}
            onClose={onClose}
            onSave={onSave}
            validate={draft => {
                const error = validateChartPresentation({ ...result, ...draft });
                if (error === 'duplicate-x') return 'DuplicateX';
                if (error === 'incomplete') return 'Preview';
                if (error) return 'InvalidFields';
            }}
            preview={draft => <ChartResultCard result={{ ...result, ...draft }} interactive={false} variant="bare" />}
        />
    );
}
