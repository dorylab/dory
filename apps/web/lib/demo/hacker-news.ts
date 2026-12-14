import type { DemoDataset } from '@dory/database/postgres/impl/demo';
import { HACKER_NEWS_CONNECTION_PATH } from './connection-path';

const schemaDocument = 'Dataset and tables.md';
const metricsDocument = 'Ranking metrics and top-ten appearances.md';

const variantDocument = 'VARIANT samples.md';
const multimodalDocument = 'Multimodal samples.md';

export const hackerNewsDemo: DemoDataset = {
    version: 3,
    path: HACKER_NEWS_CONNECTION_PATH,
    name: 'Hacker News Demo',
    description: 'Explore post rankings, top-ten appearances, and domains across 720 Hacker News snapshots from June 21 through July 21, 2026.',
    knowledgeName: 'Hacker News Rankings',
    analysisRules: [
        '- Use the metric definitions in this knowledge base. If more than one definition applies and the choice affects the result, ask the user which to use.',
        '- Look for a verified query before writing SQL. Check its data source, time range, and filters before reusing it.',
    ].join('\n'),
    documents: [
        {
            fileName: schemaDocument,
            contentText: `# Dataset and tables

This DuckDB database contains 720 snapshots of the Hacker News rankings from June 21, 2026 at 17:00 through July 21, 2026 at 17:00. The source tables are default.hackernews_top and default.hackernews_history in Dory Play.

- hacker_news.top_rankings has one row per rank in each snapshot. The snapshot_at column records the observation time, rank runs from 1 to 500, and item_id identifies the post. A post can appear in multiple snapshots.
- hacker_news.items has one row per post with available details. Use id to join posts, title for display, and domain to group posts by site. The created_at column records when the post was submitted. The score and comment_count columns reflect the time its details were collected (captured_at). Historical scores and comment counts are unavailable for individual ranking snapshots.
- hacker_news.top joins rankings to post details with a left join on top_rankings.item_id = items.id. Its id column is null when details are missing. To keep the original post ID, start from top_rankings and left join items.

The 360,000 ranking rows cover 7,665 distinct post IDs. The items table contains details for 7,664 posts. Keep the 34 unmatched ranking rows when counting ranks, appearances, or distinct ranked posts.`,
        },
        {
            fileName: metricsDocument,
            contentText: `# Ranking metrics

## Top-ten appearances

A post earns one appearance for each distinct snapshot in which its rank is 10 or better. Filter to rank <= 10 and use COUNT(DISTINCT snapshot_at) per item_id. A post may leave the rankings between observations, so the snapshot count cannot establish how many consecutive hours it spent in the top ten. Sort by appearance count descending, then by post ID ascending to break ties.

## Domain coverage

Filter to the top ten, group by items.domain, and count distinct top_rankings.item_id values. A post contributes once to its domain even if it appears in many snapshots. Exclude posts with missing details or blank domains. Sort by distinct post count descending, then by domain ascending.

## Latest snapshot

Use MAX(snapshot_at) from the rankings table to find the latest snapshot in the dataset. Within that snapshot, select ranks 1 through 10 in ascending order. Keep rows with missing details, even when the title is null.`,
        },
        {
            sinceVersion: 2,
            fileName: multimodalDocument,
            contentText: `# Multimodal samples

The main.multimodal_samples table contains 12 synthetic landscapes. Each row pairs a 32-dimensional vector (embedding) with a PNG image (photo), a WAV tone (tone), a WebM video (clip), JSON metadata (metadata), Markdown notes (notes) and a small binary file (payload). All media are embedded and work offline.

Run the verified query "Explore multimodal data" and click a cell to inspect its contents. Use the column's Display as menu to switch between previews and raw values. These samples are independent of the Hacker News data.`,
        },
        {
            sinceVersion: 3,
            fileName: variantDocument,
            contentText: `# VARIANT samples

Run "Explore VARIANT data" to see how main.variant_samples stores different types in the same value column. Its 12 examples include nested objects, a list of colors, a vector, embedded media, Markdown, numbers, a boolean, binary data and a null. Expand value in the sidebar to see fields inferred from a sample of rows.`,
        },
    ],
    queries: [
        {
            title: 'Top ten posts in the latest snapshot',
            question: 'Which posts ranked in the top ten in the latest snapshot?',
            documents: [schemaDocument, metricsDocument],
            sql: `SELECT r.snapshot_at, r.rank, r.item_id, i.title
FROM hacker_news.top_rankings AS r
LEFT JOIN hacker_news.items AS i ON i.id = r.item_id
WHERE r.snapshot_at = (SELECT MAX(snapshot_at) FROM hacker_news.top_rankings)
  AND r.rank <= 10
ORDER BY r.rank;`,
        },
        {
            title: 'Posts with the most top-ten appearances',
            question: 'Which posts appeared in the top ten in the most snapshots?',
            documents: [metricsDocument, schemaDocument],
            sql: `WITH exposure AS (
    SELECT item_id, COUNT(DISTINCT snapshot_at) AS top_ten_snapshots
    FROM hacker_news.top_rankings
    WHERE rank <= 10
    GROUP BY item_id
)
SELECT e.item_id, i.title, e.top_ten_snapshots
FROM exposure AS e
LEFT JOIN hacker_news.items AS i ON i.id = e.item_id
ORDER BY e.top_ten_snapshots DESC, e.item_id
LIMIT 10;`,
        },
        {
            title: 'Domains with the most distinct top-ten posts',
            question: 'Which domains had the most distinct posts in the top ten?',
            documents: [metricsDocument, schemaDocument],
            sql: `SELECT i.domain, COUNT(DISTINCT r.item_id) AS distinct_posts
FROM hacker_news.top_rankings AS r
JOIN hacker_news.items AS i ON i.id = r.item_id
WHERE r.rank <= 10 AND NULLIF(TRIM(i.domain), '') IS NOT NULL
GROUP BY i.domain
ORDER BY distinct_posts DESC, i.domain
LIMIT 10;`,
        },
        {
            sinceVersion: 2,
            title: 'Explore multimodal data',
            question: 'How can I preview vectors, images, audio, video, JSON, Markdown and binary files in one result set?',
            documents: [multimodalDocument],
            sql: `-- Explore vectors, images, audio, video, JSON, Markdown and binary files.
-- Click a cell to open its preview.
SELECT * FROM main.multimodal_samples;`,
        },
        {
            sinceVersion: 3,
            title: 'Explore VARIANT data',
            question: 'How can I inspect different types in a single VARIANT column?',
            documents: [variantDocument],
            sql: `-- Explore different data types in a single VARIANT column.
-- Expand the value column in the sidebar to discover nested fields.
SELECT id, name, value
FROM main.variant_samples
ORDER BY id;`,
        },
    ],
};
