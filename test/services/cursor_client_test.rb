require "test_helper"

class CursorClientTest < ActiveSupport::TestCase
  Response = Data.define(:code, :body)

  class FakeHttp
    class << self
      attr_accessor :last_request, :response
    end

    def self.start(_host, _port, **)
      yield self
    end

    def self.request(request)
      self.last_request = request
      response || Response.new(code: "201", body: '{"agent":{"id":"bc-1"},"run":{"id":"run-1"}}')
    end
  end

  test "creates a v1 agent with bearer auth and an idempotency key" do
    client = Cursor::Client.new(api_key: "cursor-test-key", http: FakeHttp)
    response = client.create_agent(
      { prompt: { text: "Analyze feedback" }, repos: [ { url: "https://example.com/repo" } ] },
      idempotency_key: "attempt-1"
    )

    assert_equal "bc-1", response.dig("agent", "id")
    assert_equal "Bearer cursor-test-key", FakeHttp.last_request["Authorization"]
    assert_equal "attempt-1", FakeHttp.last_request["Idempotency-Key"]
    assert_equal "/v1/agents", FakeHttp.last_request.uri.path
    assert_equal "Analyze feedback", JSON.parse(FakeHttp.last_request.body).dig("prompt", "text")
  end

  test "refuses to call Cursor without a configured API key" do
    error = assert_raises(Cursor::Client::Error) do
      Cursor::Client.new(api_key: "", http: FakeHttp).create_agent({}, idempotency_key: "attempt-1")
    end

    assert_not error.retryable
    assert_includes error.message, "not configured"
  end

  test "treats an HTTP timeout response as retryable" do
    FakeHttp.response = Response.new(code: "408", body: '{"message":"request timed out"}')

    error = assert_raises(Cursor::Client::Error) do
      Cursor::Client.new(api_key: "cursor-test-key", http: FakeHttp)
                    .create_agent({}, idempotency_key: "attempt-1")
    end

    assert error.retryable
  ensure
    FakeHttp.response = nil
  end

  test "reads a run with a bodiless GET whose ids cannot change the path" do
    response = Response.new(code: "200", body: '{"status":"RUNNING"}')
    sent = {}
    client = Cursor::Client.new(api_key: "cursor-test-key", http: http_returning(response, sent:))

    assert_equal({ "status" => "RUNNING" }, client.run("bc/../1", "run?x=1"))
    assert_equal "GET", sent[:request].method
    assert_equal "/v1/agents/bc%2F..%2F1/runs/run%3Fx%3D1", sent[:request].path
    assert_nil sent[:request].body
    assert_nil sent[:request]["Content-Type"]
    assert_nil sent[:request]["Idempotency-Key"]
    assert_equal [ "api.cursor.com", 443, true ], sent[:target]
  end

  test "an empty success body reads as an empty response" do
    client = Cursor::Client.new(api_key: "cursor-test-key", http: http_returning(Response.new(code: "204", body: nil)))

    assert_equal({}, client.run("bc-1", "run-1"))
  end

  test "an error names the service's reason, nested or not, and falls back to the status code" do
    { '{"error":{"message":"nested"},"message":"outer"}' => "nested", '{"message":"outer"}' => "outer", "{}" => "Cursor returned HTTP 422." }.each do |body, message|
      error = request_error(http_returning(Response.new(code: "422", body:)))
      assert_equal message, error.message
      assert_not error.retryable
    end

    long = request_error(http_returning(Response.new(code: "422", body: { message: "x" * 600 }.to_json)))
    assert_equal 500, long.message.length
  end

  test "server errors and throttling are retryable and other refusals are not" do
    retryable = %w[400 404 408 409 425 429 499 500 503].select do |code|
      request_error(http_returning(Response.new(code:, body: "{}"))).retryable
    end

    assert_equal %w[408 425 429 500 503], retryable
  end

  test "a body that is not JSON is a retryable error whatever its status" do
    %w[200 404].each do |code|
      error = request_error(http_returning(Response.new(code:, body: "<html>")))
      assert_equal "Cursor returned an invalid response.", error.message
      assert error.retryable
    end
  end

  test "a connection that fails is a retryable error naming only the kind of failure" do
    [ Net::OpenTimeout, Net::ReadTimeout, SocketError, EOFError, Errno::ECONNREFUSED ].each do |failure|
      http = Object.new
      http.define_singleton_method(:start) { |*, **| raise failure, "detail" }

      error = request_error(http)
      assert_equal "Cursor could not be reached: #{failure.name}.", error.message
      assert error.retryable
    end
  end

  private

  def request_error(http)
    assert_raises(Cursor::Client::Error) { Cursor::Client.new(api_key: "cursor-test-key", http:).run("bc-1", "run-1") }
  end

  def http_returning(response, sent: {})
    connection = Object.new
    connection.define_singleton_method(:request) do |request|
      sent[:request] = request
      response
    end
    Object.new.tap do |http|
      http.define_singleton_method(:start) do |host, port, use_ssl:, **, &block|
        sent[:target] = [ host, port, use_ssl ]
        block.call(connection)
      end
    end
  end
end
