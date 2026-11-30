require "test_helper"

class WritingPassTest < ActiveSupport::TestCase
  include ActiveJob::TestHelper
  include ActionCable::TestHelper
  include CompoundWritingHelpers

  PARAGRAPHS = [
    { index: 0, kind: "heading", text: "Leverage the report" },
    { index: 1, kind: "paragraph", text: "We should utilize the report to leverage synergies across the whole team this quarter." }
  ].freeze

  setup { @document = Document.create!(title: "Doc") }

  def start(keys: %w[cw-mom], paragraphs: PARAGRAPHS, now: Time.current)
    WritingPass.start!(document: @document, requested_by_name: "A", lenses: compound_lenses(*keys), paragraphs:, now:)
  end

  def finish(pass, at: Time.current)
    pass.reviewer_keys.each { |key| pass.record_run!(key, status: "finished", findings_count: 0) }
    pass.update!(finished_at: at, created_at: at - 1.second)
    pass
  end

  def after_cooldown = Time.current + CompoundWriting::Limits.cooldown_seconds + 1

  test "start! creates a queued pass, one queued run per lens, a lens snapshot, an activity, and one job per lens" do
    pass = nil
    assert_enqueued_jobs 2, only: WritingReviewerJob do
      assert_difference -> { @document.activities.count }, 1 do
        pass = start(keys: %w[cw-hemingway cw-ai-check cw-hemingway])
      end
    end

    assert_equal "queued", pass.status
    assert_equal %w[compound-writing/cw-hemingway compound-writing/cw-ai-check], pass.reviewer_keys
    assert_equal %w[compound-writing/cw-hemingway compound-writing/cw-ai-check], pass.lens_structs.map(&:key)
    assert_equal({ "compound-writing/cw-hemingway" => { "status" => "queued" }, "compound-writing/cw-ai-check" => { "status" => "queued" } }, pass.reviewer_runs)
    assert_equal 2, pass.paragraphs.size
    assert_equal 17, pass.word_count
    activity = @document.activities.last
    assert_equal "ran_writing_reviewers", activity.action
    assert_equal "Hemingway and AI check", activity.detail
  end

  test "a pass keeps judging from its own lens snapshot when the pack changes" do
    pass = start(keys: %w[cw-mom])
    # Simulate drift the model forbids (versions are immutable) to prove the
    # pass reads its own snapshot rather than the pack.
    renamed = compound_pack.lenses.map { |lens| lens.merge("name" => "Renamed") }
    WritingPack.where(id: compound_pack.id).update_all([ "lenses = ?", renamed.to_json ])
    assert_equal "Renamed", WritingPack.find(compound_pack.id).lens("compound-writing/cw-mom").name

    assert_equal "Mom", pass.reload.lens("compound-writing/cw-mom").name
  end

  test "start! replaces the document's finished pass and its findings after the cooldown" do
    old = finish(start)
    old.findings.create!(document: @document, reviewer_key: "compound-writing/cw-mom", question_id: "insider", scope: "sentence", probability: 0.9)

    fresh = start(keys: %w[cw-nemesis], now: after_cooldown)

    assert_equal [ fresh ], @document.writing_passes.reload.to_a
    assert_equal 0, WritingFinding.where(document: @document).count
  end

  test "start! refuses to replace a pass that is still running until it has stalled" do
    running = start

    error = assert_raises(WritingPass::Throttled) { start(keys: %w[cw-nemesis], now: Time.current + 30) }
    assert_match(/already running/, error.message)
    assert_equal [ running ], @document.writing_passes.reload.to_a

    stalled = start(keys: %w[cw-nemesis], now: Time.current + CompoundWriting::Limits.stall_seconds + 1)
    assert_equal [ stalled ], @document.writing_passes.reload.to_a
  end

  test "start! enforces a cooldown between passes on one document" do
    finish(start)

    error = assert_raises(WritingPass::Throttled) { start(keys: %w[cw-nemesis], now: Time.current + 10) }
    assert_match(/Wait \d+ more seconds? before running/, error.message)

    assert_nothing_raised { start(keys: %w[cw-nemesis], now: after_cooldown) }
  end

  test "start! returns the finished pass unchanged when text and reviewers repeat" do
    finished = finish(start)

    error = assert_raises(WritingPass::Unchanged) { start(now: after_cooldown) }
    assert_equal finished, error.pass
    assert_equal [ finished ], @document.writing_passes.reload.to_a

    changed_text = PARAGRAPHS.map { |paragraph| paragraph.merge(text: "#{paragraph[:text]} And more.") }
    assert_nothing_raised { start(paragraphs: changed_text, now: after_cooldown) }
  end

  test "start! reruns a failed pass with the same text and reviewers" do
    failed = start
    failed.record_run!("compound-writing/cw-mom", status: "failed", error: "RateLimitError: slow down")
    failed.update!(finished_at: Time.current, created_at: 1.second.ago)
    assert_equal "failed", failed.reload.status

    fresh = start(now: after_cooldown)

    assert_not_equal failed.id, fresh.id
    assert_equal [ fresh ], @document.writing_passes.reload.to_a
  end

  test "start! records the estimated spend and refuses a pass over the question budget" do
    pass = start

    assert pass.estimated_nouls.positive?
    assert pass.estimated_calls.positive?
    assert_equal CompoundWriting::ParagraphDigest.of(PARAGRAPHS.map { |paragraph| paragraph[:text] }), pass.paragraphs_digest

    finish(pass)
    with_env("COMPOUND_WRITING_MAX_NOULS_PER_PASS" => "3") do
      error = assert_raises(CompoundWriting::PassBudget::Exceeded) { start(keys: %w[cw-ai-check], now: after_cooldown) }
      assert_match(/the limit is 3 passages/, error.message)
    end
    with_env("COMPOUND_WRITING_MAX_JEV_CALLS_PER_PASS" => "1") do
      assert_raises(CompoundWriting::PassBudget::Exceeded) { start(keys: %w[cw-ai-check], now: after_cooldown) }
    end
    assert_equal [ pass ], @document.writing_passes.reload.to_a
  end

  def with_env(values)
    previous = ENV.to_h.slice(*values.keys)
    values.each { |key, value| ENV[key] = value }
    yield
  ensure
    values.each_key { |key| ENV.delete(key) }
    ENV.update(previous)
  end

  test "start! refuses no reviewers and oversized documents" do
    assert_raises(ArgumentError) { WritingPass.start!(document: @document, requested_by_name: "A", lenses: [], paragraphs: PARAGRAPHS) }
    long = [ { text: (%w[word] * (WritingPass::MAX_WORDS + 1)).join(" ") } ]
    assert_raises(WritingPass::TooLarge) { start(paragraphs: long) }
    many = Array.new(WritingPass::MAX_PARAGRAPHS + 1) { { text: "one" } }
    assert_raises(WritingPass::TooLarge) { start(paragraphs: many) }
    assert_empty @document.writing_passes
  end

  test "prepare_paragraphs drops blanks, defaults kinds, and keeps the client's indexes" do
    paragraphs, words = WritingPass.prepare_paragraphs([ { "index" => 4, "kind" => "code", "text" => "a b" }, { "text" => " " }, { "index" => 7, "kind" => "heading", "text" => "H" } ])

    assert_equal [ { "index" => 4, "kind" => "paragraph", "text" => "a b" }, { "index" => 7, "kind" => "heading", "text" => "H" } ], paragraphs
    assert_equal 3, words
  end

  test "record_run! merges entries under lock and derives the pass status" do
    pass = start(keys: %w[cw-mom cw-nemesis])

    pass.record_run!("compound-writing/cw-mom", status: "running")
    assert_equal "running", pass.reload.status

    pass.record_run!("compound-writing/cw-mom", status: "finished", findings_count: 3)
    assert_equal "running", pass.reload.status
    assert_equal 3, pass.reviewer_runs["compound-writing/cw-mom"]["findings_count"]
    assert pass.reviewer_runs["compound-writing/cw-mom"]["finished_at"].present?
    assert_equal "queued", pass.reviewer_runs["compound-writing/cw-nemesis"]["status"]

    pass.record_run!("compound-writing/cw-nemesis", status: "failed", error: "RateLimitError: slow down")
    pass.reload
    assert_equal "finished", pass.status
    assert pass.finished_at.present?
    assert_equal "RateLimitError: slow down", pass.reviewer_runs["compound-writing/cw-nemesis"]["error"]
  end

  test "a pass whose every reviewer failed is failed" do
    pass = start(keys: %w[cw-mom])
    pass.record_run!("compound-writing/cw-mom", status: "failed", error: "boom")

    assert_equal "failed", pass.reload.status
  end

  test "as_props lists active findings in document order with the question note" do
    pass = start(keys: %w[cw-ai-check])
    later = pass.findings.create!(document: @document, reviewer_key: "compound-writing/cw-ai-check", question_id: "vocabulary", scope: "phrase", paragraph_index: 1, paragraph_text: "p", quote: "leverage", quote_offset: 30, probability: 0.91)
    pass.findings.create!(document: @document, reviewer_key: "compound-writing/cw-ai-check", question_id: "vocabulary", scope: "phrase", paragraph_index: 1, paragraph_text: "p", quote: "utilize", quote_offset: 10, probability: 0.9)
    later.dismiss!

    props = pass.reload.as_props
    assert_equal [ "utilize" ], props[:findings].map { |finding| finding[:quote] }
    assert_equal "Stock AI vocabulary or template", props[:findings].first[:note]
    assert_equal 2, props[:paragraph_count]
    assert_equal [ "compound-writing/cw-ai-check" ], props[:lenses].map { |lens| lens[:key] }
  end

  test "dismiss! broadcasts a writing_pass event once" do
    pass = start(keys: %w[cw-ai-check])
    finding = pass.findings.create!(document: @document, reviewer_key: "compound-writing/cw-ai-check", question_id: "vocabulary", scope: "phrase", probability: 0.9)

    assert_broadcasts(DocumentMetaChannel.broadcasting_for(@document), 1) { finding.dismiss! }
    assert finding.reload.dismissed_at.present?
  end

  test "prepare_paragraphs refuses more characters than the cap even in few words, and allows the cap" do
    at_cap = [ { text: "a" * (WritingPass::MAX_CHARS - 1) }, { text: "b" } ]
    paragraphs, words = WritingPass.prepare_paragraphs(at_cap)
    assert_equal [ 2, 2 ], [ paragraphs.size, words ]

    error = assert_raises(WritingPass::TooLarge) { WritingPass.prepare_paragraphs(at_cap + [ { text: "c" } ]) }
    assert_match(/limit 60,000 characters/, error.message)
  end

  test "prepare_paragraphs drops entries that are not paragraphs" do
    paragraphs, words = WritingPass.prepare_paragraphs([ "loose text", 7, nil, { "text" => "kept" } ])

    # The surviving paragraph's index is its place in what the client sent.
    assert_equal [ { "index" => 3, "kind" => "paragraph", "text" => "kept" } ], paragraphs
    assert_equal 1, words
  end

  test "the cooldown message counts whole seconds up and ends with the cooldown" do
    ended = Time.current.change(usec: 0)
    pass = finish(start, at: ended)
    over = ended + CompoundWriting::Limits.cooldown_seconds
    message = ->(now) { assert_raises(WritingPass::Throttled) { pass.refuse_replacement!(%w[other], "digest", now:) }.message }

    assert_equal "Wait 2 more seconds before running the reviewers again.", message.(over - 1.5)
    assert_equal "Wait 1 more second before running the reviewers again.", message.(over - 1)
    assert_equal "Wait 1 more second before running the reviewers again.", message.(over - 0.5)
    assert_nothing_raised { pass.refuse_replacement!(%w[other], "digest", now: over) }
  end

  test "record_run! refuses a status it does not know and keeps the run as it was" do
    pass = start
    before = pass.reviewer_runs

    assert_no_broadcasts(DocumentMetaChannel.broadcasting_for(@document)) do
      assert_raises(ArgumentError) { pass.record_run!("compound-writing/cw-mom", status: "paused") }
    end
    assert_equal [ before, "queued" ], [ pass.reload.reviewer_runs, pass.status ]
  end

  test "a pass whose every reviewer is queued again is queued and no longer finished" do
    pass = finish(start)
    assert_equal "finished", pass.reload.status

    pass.record_run!("compound-writing/cw-mom", status: "queued")

    assert_equal "queued", pass.reload.status
    assert_nil pass.finished_at
  end

  test "as_props reports when the pass finished, and nothing before it has" do
    pass = start
    assert_nil pass.as_props[:finished_at]

    finish(pass, at: Time.utc(2026, 3, 4, 5, 6, 7))
    assert_equal "2026-03-04T05:06:07Z", pass.reload.as_props[:finished_at]
  end

  test "dismissing a finding again keeps the first dismissal and broadcasts nothing" do
    pass = start(keys: %w[cw-ai-check])
    finding = pass.findings.create!(document: @document, reviewer_key: "compound-writing/cw-ai-check", question_id: "vocabulary", scope: "phrase",
                                    probability: 0.9, dismissed_at: Time.utc(2026, 1, 1))

    assert_no_broadcasts(DocumentMetaChannel.broadcasting_for(@document)) { finding.dismiss! }
    assert_equal Time.utc(2026, 1, 1), finding.reload.dismissed_at
  end

  test "a finding whose reviewer or question is not in the pass's snapshot has no note" do
    pass = start(keys: %w[cw-ai-check])
    [ %w[compound-writing/cw-gone vocabulary], %w[compound-writing/cw-ai-check gone] ].each do |reviewer_key, question_id|
      finding = pass.findings.create!(document: @document, reviewer_key:, question_id:, scope: "phrase", quote: "leverage", probability: 0.906)

      assert_nil finding.question
      assert_equal [ nil, "leverage", 0.91 ], finding.as_props.values_at(:note, :quote, :probability)
    end
  end
end
