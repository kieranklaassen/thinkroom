class AgentGuide
  # The prose rules of participation, shared by the JSON state and the WebMCP
  # document guide.
  module Notes
    class << self
      def build(document, revision_workflow: nil)
        source_name = document.html? ? "HTML" : "Markdown"
        notes = [
          "Identity: send an X-Agent-Name header on every request. Suggestions, comments, presence, and event writes require it; document creation permits no header but then records no agent seed attribution. The name flows through suggestion attribution, provenance, presence, and activity.",
          "Source contract: content_format is immutable. content is canonical #{source_name} source; plain_text is the rendered text for context and matching. Humans edit a rendered document in the browser — never send ProseMirror JSON or Yjs data through the HTTP API.",
          "All your writes go through the same provenance/suggestion machinery as the human UI. There is no side channel: you propose, humans review.",
          "Text you contribute is marked kind=ai provenance (with your agent name as author) and tinted in the editor until a human advances its review state (pending -> reviewed -> endorsed).",
          "Documents you create with source content are pre-attributed as 100% unreviewed AI prose. Before any editor session opens the doc, the provenance summary is derived from the seed source and replaced by the first editor snapshot.",
          "Updating: PATCH /api/docs/:slug revises your document in place — same slug, same share URL — so revisions stay at the link you already shared. Prefer a targeted replacement: send replaces (exact text quoted verbatim from the content field, matching exactly once — unlike suggestion replaces targets, which quote plain_text) plus with (the new source; empty string deletes) instead of resending the whole document. Send full content only for a wholesale rewrite. An authenticated owner (a Bearer token from `thinkroom login`) can revise their own live document; non-owners get a 409 and should propose suggestions instead.",
          "Connected editors see your suggestions, comments, and presence live over WebSocket — no refresh needed on their side.",
          "Reading state: use plain_text as working context and content when source fidelity matters. This document expects #{source_name} suggestion bodies. State may lag if no human has the document open — the Yjs CRDT state is always authoritative.",
          "Sketches: inline Excalidraw scenes appear in content and are summarized in plain_text from their human description and text labels. Treat the scene as editable source and SVG as a derived browser export; embedded bitmap files are not supported. To author one in Markdown, embed a fenced excalidraw block following content_contract.sketches.markdown_source (formatVersion, id, description, height, and a full excalidraw scene with type/version/appState/files) — copy its example to start. A recognized sketch shows in plain_text as \"Sketch: <description> — <labels>\"; raw scene JSON in plain_text means the block was not recognized, and the create response then returns normalized: true with a warning.",
          "Suggestion targeting: use a unique quote from plain_text for replaces or anchor_text; source-formatted quotes are parsed too. A missing or ambiguous replaces target stays pending and changes nothing. A missing anchor_text falls back to appending if a human accepts it.",
          "Tracked changes use <ins data-suggestion-id> / <del data-suggestion-id> in the source snapshot. They are human-typed suggestions pending review, not your proposals, and are not resolvable through this API.",
          "Review is human-gated by design: accepting/rejecting suggestions and advancing review states happen in the editor, by humans. Your job is to propose well.",
          "Ownership: a human can claim a document in the browser; claimed docs show an owner in this payload (claimable: false means nobody can ever claim it, e.g. the demo). Claiming is browser-only (cookie-based) — agents cannot claim, so don't POST to any claim path. When a human claims, a claimed_document activity appears in the event feed with their name.",
          "Link access: link_access is edit, comment, or view. can_write permits document updates and suggestions; can_comment permits comments. Comment links allow comments but not suggestions or document writes, and View links allow reads/presence/events only. editing_locked remains a compatibility field and is true for both comment and view. Disallowed writes return 423. Agents cannot change this setting.",
          "A claimed document can be deleted by its owner, after which every endpoint here returns 404. Treat a 404 on a previously-working slug as deletion, not an outage to retry.",
          "Document creation, suggestion, and comment writes are rate-limited per source IP. A 429 response means retry later; inspect each endpoint's rate_limits field for the current windows."
        ]
        if revision_workflow
          notes.insert(
            6,
            "Revising a claimed document: #{revision_workflow[:guidance]} " \
            "#{revision_workflow[:when_no_open_comments]}"
          )
        end
        if document.html?
          notes.insert(
            9,
            "HTML normalization: semantic body HTML is supported, not arbitrary page HTML/CSS. Scripts, embedded content, full-page metadata, <style> blocks, classes, remote images, and inline styles other than table-cell text alignment are removed. Upload images through api.upload_image and use the returned src exactly."
          )
        end
        notes << "WebMCP: in a supporting browser the share URL registers `thinkroom_*` tools that call these same endpoints anonymously with your `agent_name`; the notes above apply unchanged. On a page the viewer can edit, `thinkroom_update_document` replaces the whole document in-page through the live editor, attributed to your `agent_name` as pending AI provenance; comment and view links never register it."
        notes
      end
    end
  end
end
