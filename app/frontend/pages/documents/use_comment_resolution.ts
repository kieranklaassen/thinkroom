import { useCallback, useRef, useState, type RefObject } from 'react'
import { router } from '@inertiajs/react'
import type { CommentPayload } from '../../types/payloads'
import { isLostConnection } from './comment_connection'

interface Options {
  commentsRef: RefObject<CommentPayload[]>
  canComment: boolean
  identityName: string
}

/** Resolving comments, and which of them could not be confirmed. */
export function useCommentResolution({ commentsRef, canComment, identityName }: Options) {
  const [resolvingComments, setResolvingComments] = useState(new Set<number>())
  const [resolveErrors, setResolveErrors] = useState(new Set<number>())
  const resolvingRef = useRef(new Set<number>())

  const resolveComment = useCallback(
    (comment: CommentPayload) => {
      // Optimistic placeholders (negative id) have no server row yet — a
      // PATCH against them would 404 (the panel also hides the button).
      const current = commentsRef.current.find((row) => row.id === comment.id)
      if (comment.id <= 0 || !current || current.resolved || !canComment || resolvingRef.current.has(comment.id)) return
      resolvingRef.current.add(comment.id)
      setResolvingComments(new Set(resolvingRef.current))
      const failed = () => {
        setResolveErrors((errors) => new Set(errors).add(comment.id))
        return false
      }
      let confirmed = false
      router
        .optimistic((props: { comments?: CommentPayload[] }) => ({
          comments: (props.comments ?? []).map((c) =>
            c.id === comment.id ? { ...c, resolved: true } : c,
          ),
        }))
        .patch(
          `/comments/${comment.id}/resolve`,
          { by: identityName },
          {
            preserveScroll: true, only: ['comments', 'activities', 'ownership'], async: true,
            onSuccess: () => {
              confirmed = true
              setResolveErrors((errors) => {
                if (!errors.has(comment.id)) return errors
                const next = new Set(errors)
                next.delete(comment.id)
                return next
              })
            },
            onError: () => { failed() },
            onHttpException: failed,
            onNetworkError: (error) => {
              failed()
              return !isLostConnection(error)
            },
            onCancel: () => { failed() },
            onFinish: () => {
              resolvingRef.current.delete(comment.id)
              setResolvingComments(new Set(resolvingRef.current))
              // A confirmed response already carries fresh comments. Reconcile
              // uncertain outcomes; Inertia preserves any pending optimistic post.
              if (!confirmed) router.reload({ only: ['comments', 'ownership'], onHttpException: () => false, onNetworkError: (error) => !isLostConnection(error) })
            },
          },
        )
    },
    [commentsRef, identityName, canComment],
  )

  return { resolvingComments, resolveErrors, setResolveErrors, resolveComment }
}
