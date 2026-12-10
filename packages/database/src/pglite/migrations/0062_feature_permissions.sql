-- Existing roles keep the feature access previously checked through workspace.
UPDATE organization_roles
SET permission = (jsonb_build_object(
    'work', permission::jsonb->'workspace',
    'report', permission::jsonb->'workspace',
    'comparison', permission::jsonb->'workspace',
    'artifact', permission::jsonb->'workspace',
    'runHistory', CASE WHEN (permission::jsonb->'workspace') @> '["read"]'::jsonb
                       THEN '["read"]'::jsonb ELSE '[]'::jsonb END
) || permission::jsonb)::text
WHERE jsonb_typeof(permission::jsonb->'workspace') = 'array';
--> statement-breakpoint
-- Folder edits and connector maintenance previously used the workspace writer flag.
UPDATE organization_roles
SET permission = jsonb_set(permission::jsonb, '{knowledge}', (permission::jsonb->'knowledge') || '["organize"]'::jsonb)::text
WHERE (permission::jsonb->'workspace') @> '["write"]'::jsonb
  AND ((permission::jsonb->'knowledge') ?| ARRAY['read','write'])
  AND NOT ((permission::jsonb->'knowledge') ? 'organize');
