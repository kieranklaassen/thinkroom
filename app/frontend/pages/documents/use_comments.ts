import { useCallback, useRef, type RefObject } from 'react'
import type { EditorView } from '@milkdown/kit/prose/view'
import type { CommentRange } from '../../editor/comment_anchors'
import type { CommentPayload } from '../../types/payloads'
import { useCommentComposer } from './use_comment_composer'
import { useCommentPosting, type FailedComment } from './use_comment_posting'
import { useCommentResolution } from './use_comment_resolution'

export type { FailedComment }

interface Options {
  comments: CommentPayload[]
  canComment: boolean
  slug: string
  identityName: string
  viewRef: RefObject<EditorView | null>
  /** Mode switches close the composer without posting (same as Cancel). */
  effectiveMode: string
  isMobile: boolean
  /** Keeps the anchor highlight tracking edits around the anchor. */
  docTick: number
}

export interface Comments {
  failedComment: FailedComment | null
  retryFailedComment: () => void
  checkFailedComment: () => void
  dismissFailedComment: () => void
  checkingComment: boolean
  commentNotice: string | null
  clearCommentNotice: () => void
  resolvingComments: Set<number>
  /** Anchor text for the open composer, or null when closed. */
  composerAnchor: string | null
  /** The desktop anchored composer card is open (mobile uses the sheet). */
  composerOpen: boolean
  getComposerRange: () => CommentRange | null
  openComposer: (anchorText: string) => void
  /** Close without posting and return focus to the editor. */
  closeComposer: () => void
  /** Close without posting or refocusing (mobile sheet cancel). */
  cancelComposer: () => void
  submitComment: (body: string, anchorText: string | null) => void
  submitAnchoredComment: (body: string) => void
  resolveComment: (comment: CommentPayload) => void
}

/** Comment submission/resolution and the anchored composer lifecycle. */
export function useComments({
  comments,
  canComment,
  slug,
  identityName,
  viewRef,
  effectiveMode,
  isMobile,
  docTick,
}: Options): Comments {
  const commentsRef = useRef(comments)
  commentsRef.current = comments
  const { composerAnchor, composerOpen, getComposerRange, openComposer, cancelComposer, closeComposer } =
    useCommentComposer({ viewRef, effectiveMode, isMobile, docTick })
  const {
    postingRef,
    failedComment,
    commentNotice,
    setCommentNotice,
    checkingComment,
    submitComment,
    retryFailedComment,
    checkFailedComment,
    dismissFailedComment,
  } = useCommentPosting({ commentsRef, canComment, slug, identityName, cancelComposer })
  const { resolvingComments, resolveErrors, setResolveErrors, resolveComment } =
    useCommentResolution({ commentsRef, canComment, identityName })

  const openComposerWhenIdle = useCallback((anchorText: string) => {
    if (postingRef.current || failedComment) return
    openComposer(anchorText)
  }, [postingRef, failedComment, openComposer])

  const submitAnchoredComment = useCallback(
    (body: string) => {
      submitComment(body, composerAnchor)
      viewRef.current?.focus()
    },
    [submitComment, composerAnchor, viewRef],
  )

  return {
    failedComment,
    retryFailedComment,
    checkFailedComment,
    dismissFailedComment,
    checkingComment,
    commentNotice: resolveErrors.size > 0
      ? 'Could not confirm resolution. Check your connection and try Resolve again if the comment is still open.'
      : resolvingComments.size > 0 ? 'Resolving comment…' : commentNotice,
    clearCommentNotice: () => {
      setCommentNotice(null)
      setResolveErrors(new Set())
    },
    resolvingComments,
    composerAnchor,
    composerOpen,
    getComposerRange,
    openComposer: openComposerWhenIdle,
    closeComposer,
    cancelComposer,
    submitComment,
    submitAnchoredComment,
    resolveComment,
  }
}
