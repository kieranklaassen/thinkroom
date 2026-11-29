import { useCallback, useRef, useState, type RefObject } from 'react'
import { router } from '@inertiajs/react'
import type { CommentPayload } from '../../types/payloads'
import { isLostConnection } from './comment_connection'

export interface FailedComment {
  body: string
  anchor: string | null
  message: string
  uncertain: boolean
  previousIds: number[]
  authorName: string
  checkedMissing: boolean
}

interface Options {
  commentsRef: RefObject<CommentPayload[]>
  canComment: boolean
  slug: string
  identityName: string
  cancelComposer: () => void
}

/** Posting a comment, and recovering one that failed or may have been saved. */
export function useCommentPosting({ commentsRef, canComment, slug, identityName, cancelComposer }: Options) {
  const [failedComment, setFailedComment] = useState<FailedComment | null>(null)
  const [commentNotice, setCommentNotice] = useState<string | null>(null)
  const [checkingComment, setCheckingComment] = useState(false)
  const postingRef = useRef(false)
  const checkGeneration = useRef(0)

  const submitComment = useCallback(
    (body: string, anchorText: string | null) => {
      if (postingRef.current || !canComment || !body.trim()) return
      postingRef.current = true
      checkGeneration.current++
      setCheckingComment(false)
      setFailedComment(null)
      setCommentNotice(null)
      cancelComposer()
      const previousIds = commentsRef.current.map((comment) => comment.id)
      const failed = (message: string, uncertain = false) => {
        setFailedComment({ body, anchor: anchorText, message, uncertain, previousIds, authorName: identityName, checkedMissing: false })
        return false
      }
      const optimisticComment: CommentPayload = {
        id: -Date.now(),
        author_name: identityName,
        author_kind: 'human',
        body,
        anchor_text: anchorText,
        resolved: false,
        created_at: new Date().toISOString(),
      }
      router
        .optimistic((props: { comments?: CommentPayload[] }) => ({
          comments: [...(props.comments ?? []), optimisticComment],
        }))
        .post(
          `/d/${slug}/comments`,
          { body, anchor_text: anchorText, author_name: identityName },
          {
            preserveScroll: true, only: ['comments', 'activities', 'ownership'], async: true,
            onError: (errors) => { failed(String(errors.comment ?? 'Could not post this comment.')) },
            onHttpException: (response) => failed(`Could not post this comment (${response.status}).`, response.status >= 500 || response.status === 408),
            onNetworkError: (error) => {
              failed('Connection lost. This comment may already be saved.', true)
              return !isLostConnection(error)
            },
            onCancel: () => { failed('Posting was interrupted. Check whether the comment was saved.', true) },
            onFinish: () => { postingRef.current = false },
          },
        )
    },
    [commentsRef, slug, identityName, canComment, cancelComposer],
  )

  const retryFailedComment = useCallback(() => {
    if (!failedComment || (failedComment.uncertain && !failedComment.checkedMissing) || !canComment) return
    submitComment(failedComment.body, failedComment.anchor)
  }, [failedComment, canComment, submitComment])

  const checkFailedComment = useCallback(() => {
    if (!failedComment || checkingComment) return
    const generation = ++checkGeneration.current
    setCheckingComment(true)
    router.reload({
      only: ['comments', 'ownership'],
      onSuccess: (page) => {
        if (generation !== checkGeneration.current) return
        const rows = page.props.comments as CommentPayload[]
        const saved = rows.some((row) => !failedComment.previousIds.includes(row.id) && row.id > 0 &&
          row.author_kind === 'human' && row.author_name === failedComment.authorName &&
          row.body === failedComment.body && row.anchor_text === failedComment.anchor)
        if (saved) {
          setFailedComment(null)
          setCommentNotice('A matching comment is already saved. It was not posted again.')
        } else {
          setFailedComment({ ...failedComment, checkedMissing: true, message: 'No saved copy found yet. Check again, or retry anyway. Retrying could create a duplicate if the original request is still completing.' })
        }
      },
      onHttpException: () => false,
      onNetworkError: (error) => !isLostConnection(error),
      onFinish: () => { if (generation === checkGeneration.current) setCheckingComment(false) },
    })
  }, [failedComment, checkingComment])

  const dismissFailedComment = () => {
    checkGeneration.current++
    setCheckingComment(false)
    setFailedComment(null)
  }

  return {
    postingRef,
    failedComment,
    commentNotice,
    setCommentNotice,
    checkingComment,
    submitComment,
    retryFailedComment,
    checkFailedComment,
    dismissFailedComment,
  }
}
