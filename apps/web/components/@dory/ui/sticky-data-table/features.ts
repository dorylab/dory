import { columnFilteringFeature, columnVisibilityFeature, createFilteredRowModel, createSortedRowModel, filterFns, rowSortingFeature, sortFns, tableFeatures } from '@tanstack/table-core';

export const stickyTableFeatures = tableFeatures({ columnVisibilityFeature });

export const sortableTableFeatures = tableFeatures({
    columnVisibilityFeature,
    columnFilteringFeature,
    rowSortingFeature,
    filteredRowModel: createFilteredRowModel(),
    sortedRowModel: createSortedRowModel(),
    filterFns,
    sortFns,
});
