import { Link } from '@inertiajs/react'
import { ContentsRow } from '../../components/contents_row'
import { useNotReady } from '../../lib/use_not_ready'
import type { DocLink } from './document_lists'
import type { ContentsFilters } from './use_contents_filters'
import { useDocumentActions } from './use_document_actions'
import type { PinnedList } from './use_pinned_list'

const CONTENTS_WINDOW = 50

const pluralPages = (count: number) => (count === 1 ? '1 page' : `${count} pages`)

interface Props {
  yours: DocLink[]
  yoursCount: number
  archivedCount: number
  archived?: DocLink[]
  filters: ContentsFilters
  pins: PinnedList
  nativeApp: boolean
}

/** The right page: the reader's own pages, and the archived ones below them. */
export function ContentsPage({ yours, yoursCount, archivedCount, archived, filters, pins, nativeApp }: Props) {
  const {
    contentsHeadingRef,
    setSelectedTag,
    setShowAllEarlier,
    availableTags,
    activeTag,
    needle,
    filterActive,
    visibleDocuments,
    thisWeek,
    visibleEarlier,
    hiddenEarlierCount,
    clearFilters,
    touchFilters,
  } = filters
  const { pinnedSlugs, pendingPins, setPin } = pins
  const notReady = useNotReady()
  const {
    deletingSlug,
    deleteError,
    swipeCloseSignal,
    deleteDocument,
    showArchived,
    toggleArchived,
    notice,
    setNotice,
    setArchived,
  } = useDocumentActions()

  const contentsGroup = (title: string, documents: DocLink[]) => {
    if (documents.length === 0) return null
    const headingId = `contents-${title.toLowerCase().replace(/\s+/g, '-')}`
    return (
      <section className="contents-group" aria-labelledby={headingId}>
        <h3 id={headingId}>{title}</h3>
        <ul className="contents-list">
          {documents.map((document) => (
            <ContentsRow
              key={document.slug}
              document={document}
              pinned={pinnedSlugs.has(document.slug)}
              pending={pendingPins.has(document.slug)}
              onTogglePin={() => setPin(document, pinnedSlugs.has(document.slug))}
              onArchive={() => setArchived(document, true)}
              onDelete={() => deleteDocument(document.slug)}
              swipe={
                nativeApp
                  ? {
                      deleting: deletingSlug === document.slug,
                      onDelete: () => deleteDocument(document.slug),
                      closeSignal: swipeCloseSignal,
                    }
                  : undefined
              }
            />
          ))}
        </ul>
      </section>
    )
  }

  return (
    <section className="notebook-page notebook-page--right" aria-labelledby="contents-heading">
      <div className="contents-heading">
        <h2 id="contents-heading" ref={contentsHeadingRef}>
          Contents
        </h2>
        {availableTags.length > 0 && (
          <div className="contents-filters" aria-label="Filter pages by tag">
            <button
              type="button"
              aria-pressed={activeTag === null}
              {...notReady}
              onClick={() => {
                touchFilters()
                setSelectedTag(null)
              }}
            >
              All
            </button>
            {availableTags.map((tag) => (
              <button
                type="button"
                key={tag.toLowerCase()}
                aria-pressed={activeTag === tag}
                {...notReady}
                onClick={() => {
                  touchFilters()
                  setSelectedTag(tag)
                }}
              >
                {tag}
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="notebook-sr-only" aria-live="polite">
        {filterActive ? `${pluralPages(visibleDocuments.length)} match` : ''}
      </p>
      {filterActive && needle && yoursCount > CONTENTS_WINDOW && (
        <p className="notebook-hint">
          Searching your newest {CONTENTS_WINDOW} of {yoursCount} pages.
        </p>
      )}

      {/* Above the list branches: a failed delete re-scopes the props,
          and the message must survive whatever the list becomes. */}
      {deleteError && (
        <p className="document-delete-error" role="alert">
          {deleteError}
        </p>
      )}
      <div className="contents-notice" role="status">
        {notice && (
          <>
            <span>{notice.text}</span>
            {notice.undo && (
              <button
                className="notebook-text-button"
                type="button"
                onClick={() => {
                  const undo = notice.undo
                  setNotice(null)
                  undo?.()
                }}
              >
                Undo
              </button>
            )}
          </>
        )}
      </div>
      {yours.length === 0 ? (
        <p className="notebook-hint notebook-empty">
          Your pages will be listed here. Start with New page, or copy the agent prompt and let
          an agent write the first draft.
        </p>
      ) : visibleDocuments.length === 0 ? (
        <div className="notebook-empty">
          <p className="notebook-hint">No pages match.</p>
          <button className="notebook-text-button" type="button" onClick={clearFilters}>
            Clear filters
          </button>
        </div>
      ) : (
        <div className="contents-groups">
          {contentsGroup('This week', thisWeek)}
          {contentsGroup('Earlier', visibleEarlier)}
          {hiddenEarlierCount > 0 && (
            <button
              className="document-reveal"
              type="button"
              {...notReady}
              onClick={() => setShowAllEarlier(true)}
            >
              Turn the page, {hiddenEarlierCount} more
            </button>
          )}
        </div>
      )}
      {(yours.length > 0 || archivedCount > 0) && (
        <div className="contents-footer">
          <span>
            {pluralPages(yoursCount)}
            {yoursCount > yours.length && ` · showing the newest ${yours.length}`}
          </span>
          {archivedCount > 0 && (
            <button
              className="contents-archived-toggle"
              type="button"
              aria-expanded={showArchived}
              aria-controls="archived-pages"
              {...notReady}
              onClick={toggleArchived}
            >
              Archived ({archivedCount})
            </button>
          )}
        </div>
      )}
      {showArchived && archivedCount > 0 && (
        <section id="archived-pages" className="contents-group" aria-labelledby="archived-heading">
          <h3 id="archived-heading">Archived</h3>
          {archived === undefined ? (
            <p className="notebook-hint">Loading…</p>
          ) : (
            <ul className="contents-list">
              {archived.map((document) => (
                <li className="contents-row archived-row" key={document.slug}>
                  <div className="contents-row-line">
                    <Link className="document-row-title" href={`/d/${document.slug}`} prefetch>
                      {document.title}
                    </Link>
                    <span className="contents-leader" aria-hidden="true" />
                    <button
                      className="notebook-text-button archived-action"
                      type="button"
                      aria-label={`Restore ${document.title}`}
                      onClick={() => setArchived(document, false)}
                    >
                      Restore
                    </button>
                    <button
                      className="notebook-text-button archived-action is-danger"
                      type="button"
                      aria-label={`Delete ${document.title}`}
                      onClick={() => deleteDocument(document.slug)}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <p className="notebook-folio" aria-hidden="true">
        ii
      </p>
    </section>
  )
}
