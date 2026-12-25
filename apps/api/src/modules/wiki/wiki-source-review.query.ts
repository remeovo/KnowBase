export const wikiSourceReviewFields = `page.id AS "pageId", page.state_version AS "stateVersion",
  snapshot.revision, pointer.view, review.reasons, review.fingerprint`;

export const wikiSourceReviewCandidates = `
  FROM kh_wiki_page page
  CROSS JOIN LATERAL (VALUES (page.draft_revision, 'draft'),
    (page.published_revision, 'published')) pointer(revision, view)
  JOIN kh_wiki_revision snapshot ON snapshot.page_id = page.id AND snapshot.revision = pointer.revision
  CROSS JOIN LATERAL (
    WITH dependency AS (
      SELECT DISTINCT (value->>'documentId')::uuid AS document_id,
        (value#>>'{reference,version}')::int AS version,
        (value#>>'{reference,contentId}')::uuid AS content_id,
        (value#>>'{reference,generation}')::uuid AS generation
      FROM (
        SELECT jsonb_array_elements(snapshot.input_sources) AS value
        UNION ALL
        SELECT jsonb_path_query(snapshot.sections, '$[*].citations[*]')
      ) references_json
    ), compared AS (
      SELECT dependency.*, document.version AS current_version, document.content_id AS current_content_id,
        document.status AS current_status, head.generation AS current_generation,
        CASE
          WHEN document.id IS NULL THEN 'deleted'
          WHEN document.status <> 'PUBLISHED' THEN 'unpublished'
          WHEN (document.version, document.content_id) IS DISTINCT FROM (dependency.version, dependency.content_id)
            THEN 'revision_changed'
          WHEN head.generation IS DISTINCT FROM dependency.generation THEN 'index_changed'
        END AS reason
      FROM dependency
      LEFT JOIN kh_document document ON document.id = dependency.document_id AND document.workspace_id = page.workspace_id
      LEFT JOIN kh_index_head head ON head.document_id = document.id AND head.pipeline = 'rag'
        AND NOT head.deleted AND head.version = document.version
    )
    SELECT array_agg(DISTINCT document_id) AS "sourceIds",
      array_agg(DISTINCT reason ORDER BY reason) FILTER (WHERE reason IS NOT NULL) AS reasons,
      encode(sha256(convert_to((jsonb_agg(jsonb_build_array(document_id, version, content_id, generation,
        reason, current_status, current_version, current_content_id,
        CASE WHEN reason = 'index_changed' THEN current_generation END)
        ORDER BY document_id, version, content_id, generation) FILTER (WHERE reason IS NOT NULL))::text, 'UTF8')), 'hex')
        AS fingerprint
    FROM compared
  ) review`;
