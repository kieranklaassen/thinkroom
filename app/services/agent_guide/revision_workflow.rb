class AgentGuide
  # The read-comment, propose, resolve loop for revising a document in place.
  module RevisionWorkflow
    class << self
      def build(document, base_url)
        api_base = "#{base_url}/api/docs/#{document.slug}"
        source_name = document.html? ? "HTML" : "Markdown"
        {
          kind: "claimed_document_comments",
          guidance: "Read open_comments, then for each comment you can address, propose one " \
                    "targeted suggestion using its anchor_text as replaces and the replacement " \
                    "source fragment as body. Resolve that comment only after the suggestion " \
                    "is successfully created. Leave comments open when targeting or suggestion " \
                    "creation fails.",
          when_no_open_comments: "If open_comments is empty, propose the change as a normal " \
                                 "suggestion; no comment resolution is required.",
          steps: [
            {
              step: 1,
              action: "read_open_comments",
              method: "GET",
              url: api_base,
              reads: "open_comments (id, body, anchor_text)",
              guidance: "Use each comment's body as the requested change and anchor_text as its target."
            },
            {
              step: 2,
              action: "propose_targeted_suggestion",
              method: "POST",
              url: "#{api_base}/suggestions",
              body: {
                replaces: "comment.anchor_text",
                body: "replacement #{source_name} source fragment",
                intent: "one-line summary of how the revision addresses the comment"
              },
              guidance: "Create one suggestion per comment you address; do not create a replacement document."
            },
            {
              step: 3,
              action: "resolve_addressed_comment",
              method: "POST",
              url: "#{api_base}/comments/:id/resolve",
              guidance: "Resolve the matching comment only after its suggestion is successfully created."
            }
          ]
        }
      end
    end
  end
end
