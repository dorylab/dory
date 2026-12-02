-- Translate the first Hacker News seed in place so saved links and user edits survive.
CREATE TEMP TABLE hn_seed_connections ON COMMIT DROP AS
SELECT c.id, c.organization_id FROM connections c
JOIN demo_installations d ON d.organization_id = c.organization_id AND d.version = 1
WHERE c.path = 'dory://hacker-news-demo' AND c.type = 'duckdb';
--> statement-breakpoint
CREATE TEMP TABLE hn_seed_models ON COMMIT DROP AS
SELECT DISTINCT m.id FROM knowledge_models m
JOIN knowledge_model_sources s ON s.knowledge_model_id = m.id
JOIN hn_seed_connections c ON c.id = s.connection_id AND c.organization_id = m.organization_id
WHERE m.description = 'Hacker News 历史榜单，覆盖 2026-06-21 至 2026-07-21 的 720 个快照，可分析帖子排名、前十曝光和域名分布。'
   OR EXISTS (SELECT FROM knowledge_query_memberships q WHERE q.knowledge_model_id = m.id
              AND q.source_connection_id = c.id AND q.source_type = 'seed' AND q.source_id = 'dory://hacker-news-demo');
--> statement-breakpoint
UPDATE connections SET description = 'Explore post rankings, top-ten appearances, and domains across 720 Hacker News snapshots from June 21 through July 21, 2026.', updated_at = now()
WHERE id IN (SELECT id FROM hn_seed_connections) AND description = 'Hacker News 历史榜单，覆盖 2026-06-21 至 2026-07-21 的 720 个快照，可分析帖子排名、前十曝光和域名分布。';
--> statement-breakpoint
UPDATE knowledge_models SET description = 'Explore post rankings, top-ten appearances, and domains across 720 Hacker News snapshots from June 21 through July 21, 2026.', updated_at = now()
WHERE id IN (SELECT id FROM hn_seed_models) AND description = 'Hacker News 历史榜单，覆盖 2026-06-21 至 2026-07-21 的 720 个快照，可分析帖子排名、前十曝光和域名分布。';
--> statement-breakpoint
DO $$
DECLARE model record; candidate text; suffix integer;
BEGIN
    FOR model IN SELECT id, organization_id FROM knowledge_models WHERE id IN (SELECT id FROM hn_seed_models)
        AND name ~ '^Hacker News 榜单分析( \([0-9]+\))?$' ORDER BY id
    LOOP
        candidate := 'Hacker News Rankings';
        suffix := 1;
        WHILE EXISTS (SELECT FROM knowledge_models WHERE organization_id = model.organization_id AND name = candidate)
        LOOP
            suffix := suffix + 1;
            candidate := 'Hacker News Rankings (' || suffix || ')';
        END LOOP;
        UPDATE knowledge_models SET name = candidate, updated_at = now() WHERE id = model.id;
    END LOOP;
END $$;
--> statement-breakpoint
WITH translation(old_name, old_content_md5, new_name, new_content) AS (VALUES
    ('数据集与表关系.md', 'f13dabe2f2733e497c8ddab48f81dc18', 'Dataset and tables.md', '# Dataset and tables

This DuckDB database contains 720 snapshots of the Hacker News rankings from June 21, 2026 at 17:00 through July 21, 2026 at 17:00. The source tables are default.hackernews_top and default.hackernews_history in Dory Play.

- hacker_news.top_rankings has one row per rank in each snapshot. The snapshot_at column records the observation time, rank runs from 1 to 500, and item_id identifies the post. A post can appear in multiple snapshots.
- hacker_news.items has one row per post with available details. Use id to join posts, title for display, and domain to group posts by site. The created_at column records when the post was submitted. The score and comment_count columns reflect the time its details were collected (captured_at). Historical scores and comment counts are unavailable for individual ranking snapshots.
- hacker_news.top joins rankings to post details with a left join on top_rankings.item_id = items.id. Its id column is null when details are missing. To keep the original post ID, start from top_rankings and left join items.

The 360,000 ranking rows cover 7,665 distinct post IDs. The items table contains details for 7,664 posts. Keep the 34 unmatched ranking rows when counting ranks, appearances, or distinct ranked posts.'),
    ('榜单指标口径（前十曝光与域名覆盖）.md', '06307814f9118c655a0c5784d9649b92', 'Ranking metrics and top-ten appearances.md', '# Ranking metrics

## Top-ten appearances

A post earns one appearance for each distinct snapshot in which its rank is 10 or better. Filter to rank <= 10 and use COUNT(DISTINCT snapshot_at) per item_id. A post may leave the rankings between observations, so the snapshot count cannot establish how many consecutive hours it spent in the top ten. Sort by appearance count descending, then by post ID ascending to break ties.

## Domain coverage

Filter to the top ten, group by items.domain, and count distinct top_rankings.item_id values. A post contributes once to its domain even if it appears in many snapshots. Exclude posts with missing details or blank domains. Sort by distinct post count descending, then by domain ascending.

## Latest snapshot

Use MAX(snapshot_at) from the rankings table to find the latest snapshot in the dataset. Within that snapshot, select ranks 1 through 10 in ascending order. Keep rows with missing details, even when the title is null.'),
    ('RULES.md', '4f50e0437da8ca049025da9bd849aea8', 'RULES.md', '- Use the metric definitions in this knowledge base. If more than one definition applies and the choice affects the result, ask the user which to use.
- Look for a verified query before writing SQL. Check its data source, time range, and filters before reusing it.')
)
UPDATE knowledge_sources s SET content_text = t.new_content, byte_size = octet_length(t.new_content),
    file_name = CASE WHEN EXISTS (SELECT FROM knowledge_sources other WHERE other.knowledge_model_id = s.knowledge_model_id
                         AND other.folder_id IS NOT DISTINCT FROM s.folder_id AND other.file_name = t.new_name AND other.id <> s.id)
                     OR EXISTS (SELECT FROM knowledge_folders f WHERE f.knowledge_model_id = s.knowledge_model_id
                         AND f.parent_id IS NOT DISTINCT FROM s.folder_id AND f.name = t.new_name)
                     THEN s.file_name ELSE t.new_name END,
    updated_at = now()
FROM translation t
WHERE s.knowledge_model_id IN (SELECT id FROM hn_seed_models) AND s.file_name = t.old_name AND md5(s.content_text) = t.old_content_md5
  AND (s.system_role = 'analysis_rules' OR s.connection_id IN (SELECT id FROM hn_seed_connections));
--> statement-breakpoint
CREATE TEMP TABLE hn_seed_queries ON COMMIT DROP AS
SELECT q.saved_query_id, q.knowledge_model_id, q.id, t.old_title, t.new_title, t.old_question, t.new_question
FROM knowledge_query_memberships q
JOIN saved_queries s ON s.id = q.saved_query_id
JOIN (VALUES
    ('最后一次快照的前十名', 'Top ten posts in the latest snapshot', '最后一次快照的前十名是谁？', 'Which posts ranked in the top ten in the latest snapshot?'),
    ('帖子前十曝光次数', 'Posts with the most top-ten appearances', '哪些帖子进入前十的快照次数最多？', 'Which posts appeared in the top ten in the most snapshots?'),
    ('进入前十的域名排行', 'Domains with the most distinct top-ten posts', '哪些域名有最多不同帖子进入前十？', 'Which domains had the most distinct posts in the top ten?')
) t(old_title, new_title, old_question, new_question) ON s.title = t.old_title OR q.question = t.old_question
WHERE q.knowledge_model_id IN (SELECT id FROM hn_seed_models) AND q.source_connection_id IN (SELECT id FROM hn_seed_connections)
  AND q.source_type = 'seed' AND q.source_id = 'dory://hacker-news-demo';
--> statement-breakpoint
UPDATE saved_queries s SET title = t.new_title, revision = s.revision + 1, updated_at = now()
FROM hn_seed_queries t WHERE s.id = t.saved_query_id AND s.title = t.old_title;
--> statement-breakpoint
UPDATE knowledge_query_memberships q SET question = t.new_question, updated_at = now()
FROM hn_seed_queries t WHERE q.knowledge_model_id = t.knowledge_model_id AND q.id = t.id AND q.question = t.old_question;
