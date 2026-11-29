# One URL, two audiences: a browser opening a share link gets the editor; an
# agent fetching the same URL programmatically gets this guide — everything it
# needs to participate, with no special knowledge beyond the link itself.
class AgentGuide
  # The guide's parts live in app/services/agent_guide/; callers use this class.
  WEBMCP_EXCLUDED_ENDPOINTS = Webmcp::EXCLUDED_ENDPOINTS
  WEBMCP_AGENT_NAME_PROPERTY = Webmcp::AGENT_NAME_PROPERTY
  WEBMCP_TOOLS = Webmcp::TOOLS
  WEBMCP_DESCRIPTION_MAX = Webmcp::DESCRIPTION_MAX

  class << self
    # The full machine-readable state payload (shared by the API and the
    # share URL's JSON representation — same document, same truth).
    def state(document, base_url)
      content = document.current_content
      open_comments = document.comments.open.order(:created_at).map(&:as_props)
      revision_workflow = revision_workflow(document, base_url) if open_comments.any?
      payload = {
        slug: document.slug,
        title: document.title,
        share_url: "#{base_url}/d/#{document.slug}",
        content_format: document.content_format,
        content: content,
        plain_text: document.plain_text,
        # Same shape the browser sees minus the viewer-specific `yours` —
        # `claimable: false` lets agents describe permanently-unclaimable
        # docs (the demo) accurately.
        ownership: document.ownership_props(nil).except(:yours),
        provenance: {
          # Who authored the seed source (nil for docs without recorded
          # authorship) — the same attribution the editor uses to mark
          # seeded text, exposed so agents see what humans see in the chip.
          seed_author_kind: document.seed_author_kind,
          seed_author_name: document.seed_author_name,
          spans: document.provenance_spans,
          summary: document.provenance_summary
        },
        pending_suggestions: document.suggestions.pending.order(:created_at).map(&:as_props),
        open_comments:,
        agents_present: document.agent_presences.active.map(&:as_props),
        recent_activity: document.activities.recent.map(&:as_props),
        content_contract: content_contract(document.content_format, base_url),
        api: endpoints(document, base_url),
        notes: notes(document, revision_workflow:)
      }
      payload[:revision_workflow] = revision_workflow if revision_workflow
      if document.content_format == "markdown"
        payload[:markdown] = content
        payload[:plain_markdown] = document.plain_markdown.presence || document.seed_markdown
      end
      payload
    end

    def revision_workflow(document, base_url)
      RevisionWorkflow.build(document, base_url)
    end

    def endpoints(document, base_url)
      Endpoints.build(document, base_url)
    end

    def create_document_endpoint(base_url)
      Endpoints.create_document(base_url)
    end

    def content_contract(format, base_url)
      ContentContract.build(format, base_url)
    end

    def notes(document, revision_workflow: nil)
      Notes.build(document, revision_workflow:)
    end

    def text(document, base_url, include_content: false)
      PlainText.build(document, base_url, include_content:)
    end

    def webmcp_tools(document, base_url, can_write: false)
      Webmcp.document_manifest(document, base_url, can_write:)
    end

    def webmcp_index_tools(base_url)
      Webmcp.index_manifest(base_url)
    end
  end
end
