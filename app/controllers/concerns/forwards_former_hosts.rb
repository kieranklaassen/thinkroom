# Sends page visits on the hosts Thinkroom used before to the same page on its
# current one. Only a browser opening a page is forwarded: agents, the CLI,
# and requests from pages that are already open keep working where they are.
module ForwardsFormerHosts
  extend ActiveSupport::Concern

  CURRENT_HOST = "thinkroom.every.to"
  FORMER_HOSTS = %w[thinkroom.kieranklaassen.com pruf.kieranklaassen.com].freeze

  included do
    before_action :forward_former_host
  end

  private

  def forward_former_host
    return unless FORMER_HOSTS.include?(request.host) && page_visit?
    return if native_app? || native_oauth_flow? || holds_guest_documents?

    # Temporary, so browsers do not remember it if a former host is needed again.
    response.headers["Cache-Control"] = "no-store"
    redirect_to "https://#{CURRENT_HOST}#{request.fullpath}", status: :found, allow_other_host: true
  end

  def page_visit?
    (request.get? || request.head?) &&
      request.headers["Accept"].to_s.include?("text/html") &&
      !request.xhr? && request.headers["X-Inertia"].blank? &&
      !request.path.start_with?("/auth/")
  end

  # A guest's documents belong to a cookie on this host, which does not follow
  # them. Signing in here moves the documents to the account.
  def holds_guest_documents?
    owner_token.present? && Document.exists?(owner_token:)
  end
end
