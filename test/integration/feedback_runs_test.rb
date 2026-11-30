require "test_helper"

class FeedbackRunsTest < ActionDispatch::IntegrationTest
  class FakeCursorClient
    attr_reader :create_calls

    def initialize
      @create_calls = []
    end

    def create_agent(payload, idempotency_key:)
      @create_calls << { payload:, idempotency_key: }
      {
        "agent" => { "id" => "bc-agent", "url" => "https://cursor.com/agents/bc-agent" },
        "run" => { "id" => "run-1", "status" => "RUNNING" }
      }
    end

    def run(_agent_id, _run_id)
      {
        "id" => "run-1",
        "status" => "FINISHED",
        "result" => "Done. https://example.com/feedback_runs/bundle/private-token",
        "git" => {
          "branches" => [
            {
              "branch" => "cursor/riffrec-improvement",
              "prUrl" => "https://github.com/kieranklaassen/thinkroom/pull/123"
            }
          ]
        }
      }
    end
  end

  setup do
    @cursor_client = FakeCursorClient.new
    Rails.application.config.x.cursor_client = @cursor_client
  end

  teardown do
    Rails.application.config.x.cursor_client = nil
  end

  test "feedback upload requires a signed-in allowlisted account" do
    post feedback_runs_path, params: archive_params
    assert_response :unauthorized

    sign_in(email: "other@example.com")
    post feedback_runs_path, params: archive_params
    assert_response :forbidden
    assert_equal 0, FeedbackRun.count
  end

  test "valid feedback uploads privately and starts one idempotent Cursor run" do
    user = sign_in
    post feedback_runs_path, params: archive_params
    assert_response :created

    run = user.feedback_runs.sole
    assert run.archive.attached?
    assert_equal "running", run.status
    assert_equal "bc-agent", run.cursor_agent_id
    assert_equal "run-1", run.cursor_run_id
    assert_equal 1, run.launch_attempt
    assert_equal 1, @cursor_client.create_calls.length
    assert_equal true, @cursor_client.create_calls.first[:payload][:autoCreatePR]
    assert_equal "main", @cursor_client.create_calls.first[:payload][:repos].sole[:startingRef]
    assert_includes @cursor_client.create_calls.first[:payload].dig(:prompt, :text), "/ce-riffrec-feedback-analysis"
    assert_includes @cursor_client.create_calls.first[:payload].dig(:prompt, :text), "/lfg"
    refute_includes response.parsed_body.keys, "result_text"

    post feedback_runs_path, params: archive_params
    assert_response :ok
    assert_equal 1, FeedbackRun.count
    assert_equal 1, @cursor_client.create_calls.length
  end

  test "upload rejects a file that is not a Riffrec ZIP" do
    sign_in
    upload = Rack::Test::UploadedFile.new(StringIO.new("not a zip"), "application/zip",
                                          original_filename: "riffrec.zip")

    post feedback_runs_path, params: {
      archive: upload,
      filename: "riffrec.zip",
      session_id: "bad-session"
    }

    assert_response :unprocessable_entity
    assert_includes response.parsed_body["error"], "not a ZIP"
    assert_equal 0, FeedbackRun.count
  end

  test "upload rejects an empty archive and a wrong extension" do
    sign_in
    empty = Rack::Test::UploadedFile.new(StringIO.new(""), "application/zip",
                                         original_filename: "riffrec.zip")
    post feedback_runs_path, params: archive_params.merge(archive: empty)
    assert_response :unprocessable_entity
    assert_includes response.parsed_body["error"], "empty"

    wrong_extension = Rack::Test::UploadedFile.new(
      StringIO.new("PK\x03\x04riffrec-data".b),
      "application/zip",
      original_filename: "riffrec.txt"
    )
    post feedback_runs_path, params: archive_params.merge(
      archive: wrong_extension,
      filename: "riffrec.txt"
    )
    assert_response :unprocessable_entity
    assert_includes response.parsed_body["error"], ".zip"
    assert_equal 0, FeedbackRun.count
  end

  test "only the owner can read status and raw Cursor output stays server-side" do
    user = sign_in
    run = create_feedback_run(user)

    get feedback_run_path(run)

    assert_response :success
    assert_equal "finished", response.parsed_body["status"]
    assert_equal "https://github.com/kieranklaassen/thinkroom/pull/123", response.parsed_body["pr_url"]
    refute_includes response.parsed_body.keys, "result_text"
    assert_includes run.reload.result_text, "[private bundle URL]"
    refute_includes run.result_text, "private-token"

    delete logout_path
    sign_in(email: "maintainer2@example.com")
    get feedback_run_path(run)
    assert_response :not_found
  end

  test "a purpose-scoped bundle token redirects without exposing a permanent blob URL" do
    user = sign_in
    run = create_feedback_run(user)
    token = run.signed_id(expires_in: 1.hour, purpose: :feedback_bundle)

    delete logout_path
    get feedback_bundle_path(token:)

    assert_response :redirect
    assert_match %r{/rails/active_storage/}, response.location
  end

  test "a tampered bundle token is rejected" do
    get feedback_bundle_path(token: "tampered")
    assert_response :not_found
  end

  test "a signed bundle token with the wrong purpose is rejected" do
    user = sign_in
    run = create_feedback_run(user)
    token = run.signed_id(expires_in: 1.hour, purpose: :another_purpose)

    get feedback_bundle_path(token:)

    assert_response :not_found
  end

  test "upload rejects a missing, malformed or overlong recording id before storing anything" do
    sign_in

    [ nil, "", "  ", [ "session-123" ], { "id" => "session-123" } ].each do |session_id|
      post feedback_runs_path, params: archive_params.merge(session_id:)
      assert_response :unprocessable_entity, session_id.inspect
      assert_equal "The Riffrec session ID is missing.", response.parsed_body["error"], session_id.inspect
    end

    post feedback_runs_path, params: archive_params.merge(session_id: "s" * 256)
    assert_response :unprocessable_entity
    assert_equal "The Riffrec session ID is too long.", response.parsed_body["error"]
    assert_equal 0, FeedbackRun.count
    assert_empty @cursor_client.create_calls

    post feedback_runs_path, params: archive_params.merge(session_id: "s" * 255)
    assert_response :created
  end

  test "upload rejects an archive field that is not a file" do
    sign_in

    [ nil, "riffrec.zip", { "tempfile" => "riffrec.zip" } ].each do |archive|
      post feedback_runs_path, params: archive_params.merge(archive:)
      assert_response :unprocessable_entity, archive.inspect
      assert_equal "Choose a Riffrec ZIP archive.", response.parsed_body["error"], archive.inspect
    end
    assert_equal 0, FeedbackRun.count
  end

  test "upload accepts an archive at the size limit and rejects one past it" do
    sign_in
    size = archive_params[:archive].size

    stub_const(FeedbackRunsController, :MAX_ARCHIVE_BYTES, size - 1) do
      post feedback_runs_path, params: archive_params
      assert_response :unprocessable_entity
      assert_includes response.parsed_body["error"], "too large"
      assert_equal 0, FeedbackRun.count
    end

    stub_const(FeedbackRunsController, :MAX_ARCHIVE_BYTES, size) do
      post feedback_runs_path, params: archive_params
      assert_response :created
    end
  end

  test "a filename that is not text falls back to the uploaded file's own name" do
    user = sign_in

    post feedback_runs_path, params: archive_params.merge(filename: { "name" => "other.zip" })

    assert_response :created
    assert_equal "riffrec-test.zip", user.feedback_runs.sole.archive.filename.to_s
  end

  test "an upload that loses the insert to an identical one answers with the winner and launches nothing" do
    user = sign_in
    winner = nil
    # The rival row lands right after this request looked for one and found none.
    rival = lambda do |*, payload|
      next unless payload[:name] == "FeedbackRun Load" && winner.nil?

      winner = :inserting
      winner = user.feedback_runs.create!(client_session_id: "session-123", status: "running", cursor_agent_id: "bc-winner")
    end

    ActiveSupport::Notifications.subscribed(rival, "sql.active_record") do
      without_uniqueness_check(FeedbackRun, :client_session_id) { post feedback_runs_path, params: archive_params }
    end

    assert_response :ok
    assert_equal winner.id, response.parsed_body["id"]
    assert_equal "running", response.parsed_body["status"]
    assert_equal [ winner ], user.feedback_runs.to_a
    assert_not winner.reload.archive.attached?
    assert_empty @cursor_client.create_calls
  end

  private

  # Both inserts of a race validate before either row is visible, so the unique
  # index is what catches the second one.
  def without_uniqueness_check(model, attribute)
    validator = model.validators_on(attribute).grep(ActiveRecord::Validations::UniquenessValidator).sole
    validator.define_singleton_method(:validate_each) { |*| }
    yield
  ensure
    validator.singleton_class.remove_method(:validate_each)
  end

  def sign_in(email: "maintainer@example.com")
    user = User.create!(name: "Feedback owner", email:, password: "thoughtful-passphrase")
    post login_path, params: { email:, password: "thoughtful-passphrase" }
    assert_response :see_other
    user
  end

  def create_feedback_run(user)
    post feedback_runs_path, params: archive_params
    assert_response :created
    user.feedback_runs.sole
  end

  def archive_params
    {
      archive: Rack::Test::UploadedFile.new(
        StringIO.new("PK\x03\x04riffrec-data".b),
        "application/zip",
        original_filename: "riffrec-test.zip"
      ),
      filename: "riffrec-test.zip",
      session_id: "session-123"
    }
  end
end
