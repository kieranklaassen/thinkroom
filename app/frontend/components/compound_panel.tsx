import { useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { timeAgo } from '../lib/time'
import { truncate } from '../lib/truncate'
import type {
  WritingFindingPayload,
  WritingPackPayload,
  WritingPassPayload,
  WritingReviewerPayload,
  WritingRunStatus,
} from '../types/payloads'

export interface CompoundPanelProps {
  /** The account's enabled lenses across its packs. */
  reviewers: WritingReviewerPayload[]
  packs: WritingPackPayload[]
  pass: WritingPassPayload | null | undefined
  enabled: boolean
  canWrite: boolean
  onToggleLens: (packId: number, key: string) => void
  onAddPack: (locator: string) => void
  onRemovePack: (packId: number) => void
  packBusy: boolean
  packError: string | null
  onDismissPackError: () => void
  onRun: () => void
  canRun: boolean
  /** The run request is in flight (a judging pass never blocks a new run). */
  requesting: boolean
  /** The live text no longer matches what the pass judged. */
  textChanged: boolean
  error: string | null
  notice: string | null
  onDismissError: () => void
  /** Null until the editor measured once; then the ids that still resolve. */
  anchoredIds: Set<number> | null
  changedIds: Set<number>
  onJumpTo: (finding: WritingFindingPayload) => void
  onHover: (finding: WritingFindingPayload | null) => void
  onDismiss: (finding: WritingFindingPayload) => void
}

const RUN_LABELS: Record<WritingRunStatus, string> = {
  queued: 'Queued',
  running: 'Reviewing…',
  finished: 'Done',
  failed: 'Failed',
}

const ORIGIN_LABELS: Record<WritingReviewerPayload['origin'], string> = {
  sidecar: 'pack-defined questions',
  curated: 'Thinkroom-curated questions',
  generated: 'questions generated from the skill description',
}

function statusLine(pass: WritingPassPayload | null | undefined, changed: number, textChanged: boolean): string {
  if (pass === undefined) return 'Loading…'
  if (pass === null) return 'Run the reviewers to see their findings in the text.'
  const runs = Object.values(pass.reviewer_runs)
  const done = runs.filter((run) => run.status === 'finished' || run.status === 'failed').length
  if (pass.status === 'queued' || pass.status === 'running') return `Reviewing, ${done} of ${runs.length} done…`
  const when = pass.finished_at ? timeAgo(pass.finished_at) : timeAgo(pass.created_at)
  const notes: string[] = []
  if (textChanged) notes.push('text changed since the last run')
  if (changed > 0) notes.push(`${changed} finding${changed === 1 ? '' : 's'} changed`)
  return `${pass.status === 'failed' ? 'Failed' : 'Finished'} ${when}${notes.length ? ` · ${notes.join(', ')}` : ''}`
}

type PackLens = WritingPackPayload['lenses'][number]
type ReviewerRun = WritingPassPayload['reviewer_runs'][string]

function runButtonTitle(enabled: boolean, canWrite: boolean, enabledCount: number): string {
  if (!enabled) return 'Reviewers are not configured on this server'
  if (!canWrite) return 'Only writers can run reviewers'
  if (enabledCount === 0) return 'Switch on at least one reviewer'
  return 'Run every reviewer that is on; a new run replaces the last one'
}

function runButtonLabel(requesting: boolean, hasRun: boolean): string {
  if (requesting) return 'Starting…'
  return hasRun ? 'Run again' : 'Run all'
}

function noFindingsMessage(lens: PackLens, run: ReviewerRun | undefined): string {
  if (!lens.enabled) return 'Off. Switch on to include it in the next run.'
  return run ? 'No findings.' : 'Not run yet.'
}

function findingTitle(canJump: boolean, changed: boolean, note: string): string {
  if (canJump) return 'Show in document'
  return changed ? 'Text changed since the run' : note
}

function groupByReviewer(findings: WritingFindingPayload[]): Map<string, WritingFindingPayload[]> {
  const byReviewer = new Map<string, WritingFindingPayload[]>()
  for (const finding of findings) {
    const list = byReviewer.get(finding.reviewer_key)
    if (list) list.push(finding)
    else byReviewer.set(finding.reviewer_key, [finding])
  }
  return byReviewer
}

function DismissibleNotice({ message, isError = false, onDismiss }: { message: string; isError?: boolean; onDismiss: () => void }) {
  return (
    <p className={isError ? 'compound-notice compound-notice--error' : 'compound-notice'} role={isError ? 'alert' : 'status'}>
      {message}
      <button type="button" className="compound-notice-dismiss" onClick={onDismiss} aria-label="Dismiss">×</button>
    </p>
  )
}

/** One pack's heading around the rows of its lenses. */
function Pack({ pack, busy, onRemove, children }: { pack: WritingPackPayload; busy: boolean; onRemove: () => void; children: ReactNode }) {
  return (
    <section className="compound-pack" aria-label={`Pack ${pack.display_name}`}>
      <header className="compound-pack-heading">
        <span className="compound-pack-copy">
          <span className="compound-pack-name">{pack.display_name}</span>
          <span className="compound-pack-meta" title={`${pack.source_locator} at ${pack.source_sha}${pack.fetched_at ? `, fetched ${timeAgo(pack.fetched_at)}` : ''}`}>
            {pack.source_locator}{pack.version ? ` · ${pack.version}` : ''} · {pack.short_sha}
          </span>
        </span>
        <button type="button" className="compound-pack-remove" onClick={onRemove} disabled={busy} aria-label={`Remove ${pack.display_name}`} title="Remove this pack from your account">
          Remove
        </button>
      </header>
      <ul className="compound-reviewers">{children}</ul>
    </section>
  )
}

interface LensRowProps {
  lens: PackLens
  run: ReviewerRun | undefined
  findings: WritingFindingPayload[]
  isExpanded: boolean
  onToggleExpanded: () => void
  packBusy: boolean
  onToggleLens: () => void
  renderFinding: (finding: WritingFindingPayload) => ReactNode
}

function LensRow({ lens, run, findings, isExpanded, onToggleExpanded, packBusy, onToggleLens, renderFinding }: LensRowProps) {
  const isOff = !lens.enabled
  return (
    <li className={`compound-reviewer ${isOff ? 'is-off' : ''}`} style={{ '--cw-color': `var(--cw-${lens.color})` } as CSSProperties}>
      <div className="compound-reviewer-row">
        <button
          type="button"
          className="compound-reviewer-main"
          aria-expanded={isExpanded}
          onClick={onToggleExpanded}
          title={`${lens.blurb} (${ORIGIN_LABELS[lens.origin]})`}
        >
          <span className="compound-swatch" aria-hidden="true" />
          <span className="compound-reviewer-copy">
            <span className="compound-reviewer-name">{lens.name}</span>
            <span className="compound-reviewer-blurb">{lens.blurb}</span>
          </span>
          <span className="compound-reviewer-state">
            {run && run.status !== 'finished' && <span className={`compound-run-state compound-run-state--${run.status}`} title={run.error}>{RUN_LABELS[run.status]}</span>}
            {!isOff && findings.length > 0 && <span className="compound-count">{findings.length}</span>}
          </span>
        </button>
        <label className="compound-switch">
          <input
            type="checkbox"
            role="switch"
            checked={!isOff}
            disabled={packBusy}
            aria-label={`${lens.name} reviewer`}
            onChange={onToggleLens}
          />
          <span className="compound-switch-track" aria-hidden="true" />
        </label>
      </div>
      {run?.status === 'failed' && run.error && <p className="compound-run-error">{run.error}</p>}
      {isExpanded && (
        <ul className="compound-findings">
          {findings.length === 0 && <li className="compound-empty">{noFindingsMessage(lens, run)}</li>}
          {findings.map(renderFinding)}
        </ul>
      )}
    </li>
  )
}

interface FindingProps {
  finding: WritingFindingPayload
  /** The lens the finding was judged with, when the pass still names it. */
  lens: WritingReviewerPayload | undefined
  changed: boolean
  anchored: boolean
  canWrite: boolean
  onJumpTo: (finding: WritingFindingPayload) => void
  onHover: (finding: WritingFindingPayload | null) => void
  onDismiss: (finding: WritingFindingPayload) => void
}

function Finding({ finding, lens, changed, anchored, canWrite, onJumpTo, onHover, onDismiss }: FindingProps) {
  const canJump = finding.scope !== 'text' && anchored && !changed
  const note = finding.note ?? lens?.questions.find((question) => question.id === finding.question_id)?.note ?? finding.question_id
  return (
    <li className={`compound-finding ${changed ? 'is-changed' : ''}`}
      onMouseEnter={canJump ? () => onHover(finding) : undefined}
      onMouseLeave={() => onHover(null)}>
      <button type="button" className="compound-finding-main" disabled={!canJump} onClick={() => onJumpTo(finding)}
        title={findingTitle(canJump, changed, note)}>
        <span className="compound-finding-note">{note}</span>
        <span className="compound-finding-quote">
          {finding.scope === 'text' ? 'Whole text' : truncate(finding.quote ?? '', 90)}
        </span>
        <span className="compound-finding-meta">
          {changed ? 'Text changed' : `${finding.scope} · ${Math.round(finding.probability * 100)}%`}
        </span>
      </button>
      {canWrite && (
        <button type="button" className="compound-finding-dismiss" onClick={() => onDismiss(finding)} aria-label="Dismiss finding" title="Dismiss until the next run">×</button>
      )}
    </li>
  )
}

/** The Add pack button, and the form it opens. The form stays open after adding. */
function AddPack({ busy, onAdd }: { busy: boolean; onAdd: (locator: string) => void }) {
  const [isOpen, setIsOpen] = useState(false)
  const [locator, setLocator] = useState('')

  if (!isOpen) {
    return (
      <button type="button" className="compound-add-pack-toggle" onClick={() => setIsOpen(true)} disabled={busy}>
        Add pack
      </button>
    )
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    onAdd(locator)
    setLocator('')
  }

  return (
    <form className="compound-add-pack" onSubmit={submit}>
      <input
        className="compound-add-pack-input"
        type="text"
        value={locator}
        placeholder="owner/repo or owner/repo@ref"
        aria-label="Marketplace to add"
        autoFocus
        disabled={busy}
        onChange={(event) => setLocator(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setIsOpen(false)
            setLocator('')
          }
        }}
      />
      <button type="submit" className="compound-add-pack-submit" disabled={busy || locator.trim() === ''}>
        {busy ? 'Adding…' : 'Add'}
      </button>
    </form>
  )
}

/**
 * Comment mode's reviewers rail for featured accounts: every pack the account
 * subscribed to, each lens with a switch, its colour, count, and run state,
 * plus Run all and an Add pack form. Switching a lens off hides its findings
 * and leaves it out of the next run; the choice lives on the account.
 * Expanding a lens lists its findings for jumping; changed ones cannot jump.
 */
export function CompoundPanel({
  reviewers, packs, pass, enabled, canWrite, onToggleLens, onAddPack, onRemovePack, packBusy, packError, onDismissPackError,
  onRun, canRun, requesting, textChanged, error, notice, onDismissError, anchoredIds, changedIds, onJumpTo, onHover, onDismiss,
}: CompoundPanelProps) {
  const [expanded, setExpanded] = useState<string | null>(null)
  const byReviewer = groupByReviewer(pass?.findings ?? [])
  // Findings carry the lens they were judged with; the pass snapshot names them.
  const snapshotLens = new Map((pass?.lenses ?? []).map((lens) => [lens.key, lens]))
  const enabledCount = reviewers.length

  const renderFinding = (finding: WritingFindingPayload) => (
    <Finding
      key={finding.id}
      finding={finding}
      lens={snapshotLens.get(finding.reviewer_key)}
      changed={changedIds.has(finding.id)}
      anchored={anchoredIds?.has(finding.id) ?? false}
      canWrite={canWrite}
      onJumpTo={onJumpTo}
      onHover={onHover}
      onDismiss={onDismiss}
    />
  )

  return (
    <section className="rail-section compound-panel" aria-label="Writing reviewers">
      <header className="rail-heading compound-heading">
        <h2>Reviewers</h2>
        <button
          type="button"
          className="compound-run"
          onClick={onRun}
          disabled={!canRun || enabledCount === 0}
          title={runButtonTitle(enabled, canWrite, enabledCount)}
        >
          {runButtonLabel(requesting, Boolean(pass))}
        </button>
      </header>
      {!enabled && (
        <p className="compound-notice" role="status">
          Reviewers are not configured on this server. Set <code>TYPESAFE_API_KEY</code> to run them.
        </p>
      )}
      {error && <DismissibleNotice isError message={error} onDismiss={onDismissError} />}
      {notice && !error && <DismissibleNotice message={notice} onDismiss={onDismissError} />}
      <p className="compound-status" role="status" aria-live="polite">{statusLine(pass, changedIds.size, textChanged)}</p>

      {packs.length === 0 && (
        <p className="compound-empty">No packs yet. Add a marketplace below, for example <code>EveryInc/compound-writing</code>.</p>
      )}
      {packs.map((pack) => (
        <Pack key={pack.id} pack={pack} busy={packBusy} onRemove={() => onRemovePack(pack.id)}>
          {pack.lenses.map((lens) => {
            const isExpanded = expanded === lens.key
            return (
              <LensRow
                key={lens.key}
                lens={lens}
                run={pass?.reviewer_runs[lens.key]}
                findings={byReviewer.get(lens.key) ?? []}
                isExpanded={isExpanded}
                onToggleExpanded={() => setExpanded(isExpanded ? null : lens.key)}
                packBusy={packBusy}
                onToggleLens={() => onToggleLens(pack.id, lens.key)}
                renderFinding={renderFinding}
              />
            )
          })}
        </Pack>
      ))}

      <footer className="compound-packs-footer">
        {packError && <DismissibleNotice isError message={packError} onDismiss={onDismissPackError} />}
        <AddPack busy={packBusy} onAdd={onAddPack} />
        <p className="compound-packs-help">
          A pack is a Claude Code plugin marketplace (<code>.claude-plugin/marketplace.json</code>, <code>skills/*/SKILL.md</code>); each skill becomes a reviewer.
        </p>
      </footer>
    </section>
  )
}
