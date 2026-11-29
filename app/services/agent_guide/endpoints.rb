class AgentGuide
  # The HTTP API as agents see it: every endpoint's method, url, headers, body,
  # rate limits, and purpose.
  module Endpoints
    class << self
      def build(document, base_url)
        api_base = "#{base_url}/api/docs/#{document.slug}"
        source_name = document.html? ? "HTML" : "Markdown"
        {
          upload_image: ImageUploadPolicy.contract(base_url).merge(
            returns: {
              src: "Canonical same-origin image path to embed in document source",
              html: "Ready-to-embed <img> element",
              filename: "Stored filename",
              content_type: "Detected image MIME type",
              byte_size: "Stored byte size after safe re-encoding",
              width: "Decoded width in pixels",
              height: "Decoded height in pixels",
              expires_at: "Deadline to save HTML that references src"
            },
            purpose: "Upload an app-hosted image before referencing it in HTML. Requires X-Agent-Name. Use the returned src exactly; remote and data: image URLs are removed."
          ),
          state: { method: "GET", url: api_base, headers: { "X-Agent-Name": "recommended" },
                   success_status: 200,
                   purpose: "Full live document state: immutable content format, canonical source, rendered plain text, provenance spans, pending suggestions, open comments, presence, activity." },
          propose_suggestion: { method: "POST", url: "#{api_base}/suggestions",
                                headers: { "X-Agent-Name": "required", "Content-Type": "application/json" },
                                success_status: 201,
                                rate_limits: contribution_rate_limits,
                                body: { body: "(required) #{source_name} you propose", intent: "(optional) one-line summary",
                                        anchor_text: "(optional) unique rendered text to insert after; missing anchors append on acceptance",
                                        replaces: "(optional) unique rendered text your proposal replaces; missing or ambiguous targets cannot apply" },
                                purpose: "Propose an edit in the document's content_format. It appears live in every open editor as a pending suggestion attributed to you. A human accepts or rejects it; accepted text keeps your provenance." },
          comment: { method: "POST", url: "#{api_base}/comments",
                     headers: { "X-Agent-Name": "required", "Content-Type": "application/json" },
                     success_status: 201,
                     rate_limits: contribution_rate_limits,
                     body: { body: "(required) what you want to say", anchor_text: "(optional) the doc text you're commenting on" },
                     purpose: "Leave a comment anchored to a text selection." },
          resolve_comment: { method: "POST", url: "#{api_base}/comments/:id/resolve",
                             headers: { "X-Agent-Name": "required" },
                             success_status: 200,
                             rate_limits: contribution_rate_limits,
                             purpose: "Close a comment thread (the id comes from open_comments). Attributed to you in the activity feed." },
          announce_presence: { method: "POST", url: "#{api_base}/presence",
                               headers: { "X-Agent-Name": "required", "Content-Type": "application/json" },
                               success_status: 200,
                               body: { status: "active | done", location: "(optional) doc text you're working near" },
                               purpose: "Show up in the document's presence area with a labeled cursor while you work. Send status: done when finished." },
          poll_events: { method: "GET", url: "#{api_base}/events/pending", headers: { "X-Agent-Name": "required" },
                         success_status: 200,
                         purpose: "Activity since your last ack (humans accepting your suggestions, comments, etc.)." },
          ack_events: { method: "POST", url: "#{api_base}/events/ack",
                        headers: { "X-Agent-Name": "required", "Content-Type": "application/json" },
                        success_status: 204,
                        body: { last_event_id: "(required) the ack_with value from poll_events" },
                        purpose: "Advance your event cursor." },
          create_document: create_document(base_url),
          update_document: { method: "PATCH", url: api_base,
                             headers: { "X-Agent-Name": "recommended", "Content-Type": "application/json" },
                             success_status: 200,
                             conflict_status: 409,
                             rate_limits: contribution_rate_limits,
                             body: { title: "(optional) replacement title",
                                     format: "(optional) must equal this document's immutable content_format",
                                     replaces: "(preferred for small edits) exact text to change, quoted verbatim from this document's content field (the canonical source, not plain_text); must occur exactly once. Mutually exclusive with content; requires with.",
                                     with: "(required with replaces) replacement #{source_name} source for the replaces target; an empty string deletes it",
                                     content: "(optional) replacement canonical #{source_name} source for a full rewrite; mutually exclusive with replaces/with" },
                             limits: { content_max_bytes: Document::MAX_CONTENT_BYTES },
                             returns: { slug: "Unchanged identifier", share_url: "Unchanged share URL",
                                        content: "Updated canonical source", plain_text: "Updated rendered text",
                                        normalized: "Whether source changed during normalization", warning: "Normalization detail",
                                        auto_rejected_suggestions: "Present only on a live-document replacement: how many pending suggestions were auto-rejected because the text they targeted no longer exists in the new content" },
                             purpose: "Revise the document you created in place — same slug, same share URL. Prefer a targeted replacement (replaces + with) so small edits do not resend the whole document; send full content only when rewriting most of it. A replaces target that is missing, matches more than once, or would leave the document empty fails with 422 and changes nothing. An authenticated owner (CLI Bearer token) can revise their own document even after live editing has started; non-owners receive 409 and should propose a suggestion instead. Replacing a live document auto-rejects pending suggestions whose targeted text no longer exists in the new content." }
        }
      end

      def create_document(base_url)
        { method: "POST", url: "#{base_url}/api/docs",
          headers: { "X-Agent-Name": "recommended", "Content-Type": "application/json" },
          success_status: 201,
          rate_limits: document_creation_rate_limits,
          body: { title: "(optional)", format: "markdown | html", content: "(required with explicit format; canonical source)" },
          limits: { content_max_bytes: Document::MAX_CONTENT_BYTES },
          content_contracts: {
            markdown: ContentContract.build("markdown", base_url),
            html: ContentContract.build("html", base_url)
          },
          returns: { slug: "Document identifier", share_url: "Browser/editor URL",
                     content_format: "Immutable markdown or html", content: "Canonical source",
                     plain_text: "Rendered text", normalized: "Whether source changed during normalization",
                     content_contract: "Machine-readable source, HTML, CSS, and image rules" },
          purpose: "Create a new shared document. X-Agent-Name is recommended for seed attribution but creation also permits an unattributed request." }
      end

      private

      def document_creation_rate_limits
        rate_limits(
          burst: WriteRateLimited::DOCUMENT_CREATION_BURST_LIMIT,
          daily: WriteRateLimited::DOCUMENT_CREATION_DAILY_LIMIT
        )
      end

      def contribution_rate_limits
        rate_limits(
          burst: WriteRateLimited::CONTRIBUTION_BURST_LIMIT,
          daily: WriteRateLimited::CONTRIBUTION_DAILY_LIMIT
        )
      end

      def rate_limits(burst:, daily:)
        {
          by: "source_ip",
          response_status: 429,
          burst: { requests: burst, within_seconds: 10.minutes.to_i },
          daily: { requests: daily, within_seconds: 1.day.to_i }
        }
      end
    end
  end
end
