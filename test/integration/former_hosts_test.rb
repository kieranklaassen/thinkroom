require "test_helper"

class FormerHostsTest < ActionDispatch::IntegrationTest
  PAGE = { "Accept" => "text/html,application/xhtml+xml" }.freeze
  FORMER = ForwardsFormerHosts::FORMER_HOSTS

  setup { @document = Document.create!(title: "Forwarded", seed_content: "# Forwarded") }

  test "a page visit on each former host goes to the same page on the current one" do
    FORMER.each do |former|
      host! former
      get "/d/#{@document.slug}/edit?from=mail", headers: PAGE

      assert_response :found
      assert_equal "https://thinkroom.every.to/d/#{@document.slug}/edit?from=mail", response.location
      assert_equal "no-store", response.headers["Cache-Control"]
    end
  end

  test "the current host and unrelated hosts are not forwarded" do
    [ "thinkroom.every.to", "www.example.com" ].each do |current|
      host! current
      get root_path, headers: PAGE

      assert_response :success
    end
  end

  test "agents, open pages and other requests stay on a former host" do
    host! FORMER.first

    get "/d/#{@document.slug}", headers: { "Accept" => "*/*" }
    assert_response :success
    get "/api/docs/#{@document.slug}", headers: PAGE
    assert_response :success
    get root_path, headers: PAGE.merge("X-Requested-With" => "XMLHttpRequest")
    assert_response :success
    get "/up", headers: PAGE
    assert_response :success
    get "/auth/failure", headers: PAGE
    refute_includes response.location.to_s, "thinkroom.every.to"
    post login_path, params: { email: "nobody@example.com", password: "wrong" }, headers: PAGE
    refute_includes response.location.to_s, "thinkroom.every.to"
  end

  test "an inertia request from an open page is not forwarded" do
    host! FORMER.first
    get root_path, headers: PAGE.merge("X-Inertia" => "true")

    refute_includes response.location.to_s, "thinkroom.every.to"
  end

  test "the native app is not forwarded" do
    host! FORMER.first
    get root_path, headers: PAGE.merge("User-Agent" => "Mozilla/5.0 Ruby Native iOS")

    assert_response :success
  end

  test "a guest who owns documents stays until they belong to an account" do
    host! FORMER.first
    get root_path, headers: { "Accept" => "*/*" }
    post claim_document_path(@document.slug)
    assert @document.reload.owner_token.present?, "the guest should own the document"

    get root_path, headers: PAGE
    assert_response :success

    user = User.create!(name: "Guest", email: "former-host@example.com", password: "thoughtful-passphrase")
    user.claim_documents!(@document.owner_token)
    get root_path, headers: PAGE
    assert_redirected_to "https://thinkroom.every.to/"
  end
end
