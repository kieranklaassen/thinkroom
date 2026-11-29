# One verbatim swap in a document's canonical source: the resulting source, or
# the reason there is none (:missing, :ambiguous or :emptying).
#
# Matching is verbatim against the canonical source — the same text `show`/GET
# return in `content` — never against rendered plain_text, which cannot be
# mapped back to source positions server-side. String#index (not a Regexp)
# keeps metacharacters in the target literal, and probing from first + 1 makes
# an overlapping self-similar target read as ambiguous while stopping at the
# second hit instead of counting every match in a large document.
TargetedReplacement = Data.define(:source, :error) do
  def self.in(source, replaces:, with:)
    first = source.index(replaces)
    return new(source: nil, error: :missing) if first.nil?
    return new(source: nil, error: :ambiguous) if source.index(replaces, first + 1)

    # Block form so backreference sequences (\1, \&) in `with` stay literal.
    replaced = source.sub(replaces) { with }
    return new(source: nil, error: :emptying) if replaced.blank?

    new(source: replaced, error: nil)
  end
end
