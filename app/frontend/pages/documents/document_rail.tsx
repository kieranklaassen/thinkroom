import type { ComponentProps } from 'react'
import { ActivityPanel } from '../../components/activity_panel'
import { CommentsPanel } from '../../components/comments_panel'
import { CompoundPanel, type CompoundPanelProps } from '../../components/compound_panel'
import { HighlightLegendPanel } from '../../components/highlight_legend_panel'

interface Props {
  isMobile: boolean
  isReading: boolean
  focusMode: boolean
  /** Null outside Comment mode and for accounts without the feature. */
  reviewers: CompoundPanelProps | null
  comments: Omit<ComponentProps<typeof CommentsPanel>, 'composerAnchor' | 'onCancelComposer'>
  onCloseComposer: () => void
  onHoverComment: ComponentProps<typeof CommentsPanel>['onHover']
  legend: ComponentProps<typeof HighlightLegendPanel>
  activity: ComponentProps<typeof ActivityPanel>
}

/** The panels beside the text on wide screens. */
export function DocumentRail({
  isMobile,
  isReading,
  focusMode,
  reviewers,
  comments,
  onCloseComposer,
  onHoverComment,
  legend,
  activity,
}: Props) {
  if (isMobile || (isReading && legend.groups.length === 0)) return null

  return (
    <aside className="doc-rail">
      {reviewers && <CompoundPanel {...reviewers} />}
      {!isReading && (
        <CommentsPanel
          {...comments}
          marginIds={focusMode ? null : comments.anchoredIds}
          // The desktop composer is the anchored card next to the
          // selection — the rail keeps the list only.
          composerAnchor={null}
          onCancelComposer={onCloseComposer}
          onHover={onHoverComment}
        />
      )}
      {/* The legend is part of reading the document — colors only
          mean something with their names — so Read mode keeps it
          (names locked, snippets still jump) while the review
          panels stay Edit/Suggest/Comment-only. */}
      <HighlightLegendPanel {...legend} canWrite={legend.canWrite && !isReading} />
      {!isReading && <ActivityPanel {...activity} />}
    </aside>
  )
}
