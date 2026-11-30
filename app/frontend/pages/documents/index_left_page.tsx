import { useState } from 'react'
import { Link, useForm } from '@inertiajs/react'
import { nativeHaptic } from '@ruby-native/react'
import { PinStar } from '../../components/pin_star'
import { userIdentity } from '../../editor/identity'
import { useClaim } from '../../lib/use_claim'
import { useNotReady } from '../../lib/use_not_ready'
import type { ViewerPayload } from '../../types/viewer'
import { LIST_PROPS, type PinnedDoc, type RecentDoc } from './document_lists'
import { useAgentPrompt } from './use_agent_prompt'
import type { PinnedList } from './use_pinned_list'

export type DayPart = 'morning' | 'afternoon' | 'evening'

function ClaimButton({ slug, claimerName }: { slug: string; claimerName: string }) {
  const { claim, claiming, claimFailed } = useClaim(slug, claimerName, { only: LIST_PROPS })
  const notReady = useNotReady()

  return (
    <button
      className="notebook-claim"
      type="button"
      disabled={claiming}
      title={claimFailed ? 'Claim failed — try again' : 'Make this document yours'}
      {...notReady}
      onClick={claim}
    >
      {claiming ? 'Claiming…' : claimFailed ? 'Try again' : 'Claim'}
    </button>
  )
}

const pinnedMeta = (document: PinnedDoc) => {
  if (!document.yours && document.owner_name) return `Owned by ${document.owner_name}`
  if (document.tags.length > 0) return document.tags.join(', ')
  return `Created ${document.created_label}`
}

interface Props {
  todayLabel: string
  dayPart: DayPart
  viewer: ViewerPayload
  csrfToken: string
  pinned: PinnedDoc[]
  pins: PinnedList
  recent: RecentDoc[]
  continueReading: RecentDoc | null
}

/** The left page: what to do next, and the pages kept or last read. */
export function LeftPage({ todayLabel, dayPart, viewer, csrfToken, pinned, pins, recent, continueReading }: Props) {
  const { pinnedSlugs, pendingPins, pinError, pinnedHeadingRef, pinnedStarRefs, setPin, unpinFromPinned } = pins
  const [identityName] = useState(() => userIdentity(viewer.name).name)
  const { post, processing } = useForm(() => ({
    name: identityName,
  }))
  const notReady = useNotReady()
  const { agentInstruction, copyState, copyInstruction } = useAgentPrompt()

  // Continue reading already shows the newest recent; Shared with you skips it.
  const shared = recent.filter((document) => document.slug !== continueReading?.slug)
  const firstName = (viewer.account?.name ?? viewer.name ?? '').trim().split(/\s+/)[0]
  const greeting = `Good ${dayPart}${firstName ? `, ${firstName}` : ''}.`

  return (
    <section className="notebook-page notebook-page--left" aria-labelledby="notebook-greeting">
      <p className="notebook-date">{todayLabel}</p>
      <h1 id="notebook-greeting" className="notebook-greeting">
        {greeting}
      </h1>
      <div className="notebook-actions">
        {/* A real form: the button is server rendered, so it can be
            clicked before hydration, when only the browser can act. */}
        <form
          action="/documents"
          method="post"
          onSubmit={(event) => {
            event.preventDefault()
            post('/documents')
          }}
        >
          <input type="hidden" name="authenticity_token" value={csrfToken} />
          <input type="hidden" name="name" value={viewer.name ?? viewer.guest_name ?? ''} />
          <button
            id="new-document-button"
            className="btn btn-primary"
            type="submit"
            disabled={processing}
            {...nativeHaptic('impact')}
          >
            {processing ? 'Creating…' : 'New page'}
          </button>
        </form>
        <button
          id="agent-start-trigger"
          className="notebook-text-button"
          type="button"
          aria-controls={copyState === 'refused' ? 'agent-start-instructions' : undefined}
          {...notReady}
          onClick={copyInstruction}
        >
          {copyState === 'copied' ? 'Copied' : 'Copy agent prompt'}
        </button>
      </div>
      <p className="notebook-sr-only" aria-live="polite">
        {copyState === 'copied' ? 'Agent prompt copied to clipboard' : ''}
      </p>
      {copyState === 'refused' && (
        <div id="agent-start-instructions" className="landing-agent-block">
          <p className="landing-agent-hint">
            Your browser blocked copying. Paste this to any agent that can make HTTP requests:
          </p>
          <code>{agentInstruction}</code>
        </div>
      )}

      <section className="notebook-section" aria-labelledby="pinned-heading">
        <h2 id="pinned-heading" className="notebook-label" tabIndex={-1} ref={pinnedHeadingRef}>
          Pinned
        </h2>
        {pinError && (
          <p className="document-tag-error" role="alert">
            {pinError}
          </p>
        )}
        {pinned.length === 0 ? (
          <p className="notebook-hint">Star any page in Contents to keep it here.</p>
        ) : (
          <ul className="pinned-list">
            {pinned.map((document, index) => (
              <li className="pinned-row" key={document.slug}>
                <PinStar
                  title={document.title}
                  pinned
                  pending={pendingPins.has(document.slug)}
                  onToggle={() => unpinFromPinned(document, index)}
                  buttonRef={(button) => {
                    if (button) pinnedStarRefs.current.set(document.slug, button)
                    else pinnedStarRefs.current.delete(document.slug)
                  }}
                />
                <Link className="pinned-title" href={`/d/${document.slug}`} prefetch>
                  <span>{document.title}</span>
                  <span className="pinned-meta">{pinnedMeta(document)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {continueReading && (
        <section className="notebook-section" aria-labelledby="continue-heading">
          <h2 id="continue-heading" className="notebook-label">
            Continue reading
          </h2>
          <Link className="continue-card" href={`/d/${continueReading.slug}`} prefetch>
            <span className="continue-title">{continueReading.title}</span>
            <span className="continue-meta">
              {continueReading.yours || !continueReading.owner_name
                ? `Created ${continueReading.created_label}`
                : `Owned by ${continueReading.owner_name}`}
            </span>
          </Link>
        </section>
      )}

      {shared.length > 0 && (
        <section className="notebook-section" aria-labelledby="shared-heading">
          <h2 id="shared-heading" className="notebook-label">
            Shared with you
          </h2>
          <ul className="shared-list">
            {shared.map((document) => (
              <li className="shared-row" key={document.slug}>
                <PinStar
                  title={document.title}
                  pinned={pinnedSlugs.has(document.slug)}
                  pending={pendingPins.has(document.slug)}
                  onToggle={() => setPin(document, pinnedSlugs.has(document.slug))}
                />
                <Link className="shared-title" href={`/d/${document.slug}`} prefetch>
                  {document.title}
                </Link>
                {document.claimable ? (
                  <ClaimButton slug={document.slug} claimerName={identityName} />
                ) : (
                  document.owner_name && <span className="shared-owner">{document.owner_name}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="notebook-folio" aria-hidden="true">
        i
      </p>
    </section>
  )
}
