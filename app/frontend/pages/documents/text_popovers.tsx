import type { ComponentProps } from 'react'
import type { EditorMode } from '../../components/mode_control'
import { ReviewPopover } from '../../components/review_popover'
import { SelectionToolbar } from '../../components/selection_toolbar'
import type { FloatingChrome, TextTarget } from './use_floating_chrome'

interface Props {
  mode: EditorMode
  canWrite: boolean
  textTarget: TextTarget | null
  chrome: FloatingChrome
  swatches: ComponentProps<typeof SelectionToolbar>['swatches']
  onComment: (text: string) => void
  onAdvanceReview: ComponentProps<typeof ReviewPopover>['onAdvance']
  onCloseReview: () => void
}

/** What opens over the targeted text: the selection toolbar, the
 *  click-to-comment button, or the AI review. */
export function TextPopovers({
  mode,
  canWrite,
  textTarget,
  chrome,
  swatches,
  onComment,
  onAdvanceReview,
  onCloseReview,
}: Props) {
  if (mode === 'read') return null

  const { selectionPopover, commentAffordance, liveReviewSpan, reviewPopover } = chrome
  const commentAction = (label: string, text: string) => ({ label, onClick: () => onComment(text) })

  return (
    <>
      {textTarget?.kind === 'selection' && chrome.selectionToolbarActive && (
        <SelectionToolbar
          rootRef={selectionPopover.ref}
          position={selectionPopover.position}
          actions={[commentAction('Comment', textTarget.text)]}
          swatches={swatches}
        />
      )}
      {textTarget?.kind === 'comment' && chrome.commentAffordanceActive && (
        <SelectionToolbar
          rootRef={commentAffordance.ref}
          position={commentAffordance.position}
          actions={[commentAction('Comment on this paragraph', textTarget.text)]}
        />
      )}
      {liveReviewSpan && chrome.reviewActive && (
        <ReviewPopover
          rootRef={reviewPopover.ref}
          span={liveReviewSpan}
          position={reviewPopover.position}
          onAdvance={onAdvanceReview}
          canReview={mode === 'edit' && canWrite}
          focusRequest={textTarget?.kind === 'review' && textTarget.keyboard ? textTarget.target : null}
          onClose={onCloseReview}
        />
      )}
    </>
  )
}
