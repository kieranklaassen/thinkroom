import type { ComponentProps } from 'react'
import { ActivityPanel } from '../../components/activity_panel'
import { CommentsPanel } from '../../components/comments_panel'
import { CompoundPanel, type CompoundPanelProps } from '../../components/compound_panel'
import { MobileDock, MobileSheet, SuggestionSheetList, type SheetKind } from '../../components/mobile_dock'

interface Props {
  isMobile: boolean
  isReading: boolean
  activeSheet: SheetKind | null
  onToggleSheet: (kind: SheetKind) => void
  onCloseSheet: () => void
  /** Null outside Comment mode and for accounts without the feature. */
  reviewers: CompoundPanelProps | null
  findingCount: number
  suggestions: ComponentProps<typeof SuggestionSheetList>
  /** The suggestions sheet was closed, so it no longer opens on one of them. */
  onClearSuggestionFocus: () => void
  comments: Omit<ComponentProps<typeof CommentsPanel>, 'composerAnchor' | 'onCancelComposer'>
  composerAnchor: string | null
  onCancelComposer: () => void
  activity: ComponentProps<typeof ActivityPanel>
}

/** The dock and the review sheets it opens: the compact layout's rail and margin. */
export function MobileTools({
  isMobile,
  isReading,
  activeSheet,
  onToggleSheet,
  onCloseSheet,
  reviewers,
  findingCount,
  suggestions,
  onClearSuggestionFocus,
  comments,
  composerAnchor,
  onCancelComposer,
  activity,
}: Props) {
  if (!isMobile || isReading) return null

  const suggestionCount = suggestions.items.length

  return (
    <>
      <MobileDock
        suggestionCount={suggestionCount}
        commentCount={comments.comments.filter((c) => !c.resolved).length}
        reviewerFindingCount={reviewers ? findingCount : undefined}
        active={activeSheet}
        onOpen={onToggleSheet}
      />
      {reviewers && activeSheet === 'reviewers' && (
        <MobileSheet title="Reviewers" onClose={onCloseSheet}>
          <CompoundPanel
            {...reviewers}
            onJumpTo={(finding) => {
              reviewers.onJumpTo(finding)
              onCloseSheet()
            }}
          />
        </MobileSheet>
      )}
      {activeSheet === 'suggestions' && (
        <MobileSheet
          title={`Suggestions${suggestionCount > 0 ? ` · ${suggestionCount}` : ''}`}
          onClose={() => {
            onCloseSheet()
            onClearSuggestionFocus()
          }}
        >
          <SuggestionSheetList {...suggestions} />
        </MobileSheet>
      )}
      {activeSheet === 'comments' && (
        <MobileSheet title="Comments" onClose={onCloseSheet}>
          <CommentsPanel
            {...comments}
            composerAnchor={composerAnchor}
            onCancelComposer={onCancelComposer}
            onJumpTo={(comment) => {
              comments.onJumpTo(comment)
              onCloseSheet()
            }}
          />
        </MobileSheet>
      )}
      {activeSheet === 'activity' && (
        <MobileSheet title="Activity" onClose={onCloseSheet}>
          <ActivityPanel {...activity} />
        </MobileSheet>
      )}
    </>
  )
}
