import { useCallback, useEffect } from 'react'
import { Head, router } from '@inertiajs/react'
import { NativeNavbar, NativeButton, NativeMenuItem, NativeFab } from '@ruby-native/react'
import type { IndexBackground } from '../../components/background_picker'
import { NotebookBar, NotebookFooter } from '../../components/documents_index/chrome'
import { ContentsPage } from '../../components/documents_index/contents_page'
import { LeftPage, type DayPart } from '../../components/documents_index/left_page'
import { setCookie } from '../../lib/cookies'
import { useIsClient } from '../../lib/use_is_client'
import { useWebmcpTools } from '../../lib/use_webmcp_tools'
import { executeManifestTool } from '../../lib/webmcp_execute'
import { errorResult, type WebmcpManifest } from '../../lib/webmcp'
import type { SharedProps } from '../../types'
import type { ViewerPayload } from '../../types/viewer'
import type { DocLink, PinnedDoc, RecentDoc } from './document_lists'
import { useContentsFilters } from './use_contents_filters'
import { usePinnedList } from './use_pinned_list'

type Props = Pick<SharedProps, 'nativeApp'> & {
  yours: DocLink[]
  yours_count: number
  archived_count: number
  // Optional prop: loaded only when the reader opens Archived.
  archived?: DocLink[]
  recent: RecentDoc[]
  pinned: PinnedDoc[]
  continue_reading: RecentDoc | null
  today_label: string
  day_part: DayPart
  ui: { background: IndexBackground }
  viewer: ViewerPayload
  csrf_token: string
  // WebMCP tool manifest (AgentGuide.webmcp_index_tools) — lazy prop.
  webmcp: WebmcpManifest
}

// The index has no document, so the guide's viewer context is the viewer only.
const INDEX_VIEWER_CONTEXT_NOTE =
  'This is the human viewer of the documents index. You act as an anonymous agent; created documents start unclaimed.'

export default function DocumentsIndex({
  yours,
  yours_count,
  archived_count,
  archived,
  recent,
  pinned,
  continue_reading,
  today_label,
  day_part,
  ui,
  viewer,
  csrf_token,
  webmcp,
  nativeApp,
}: Props) {
  // WebMCP: the index registers its two tools once (KTD5); the page component
  // is remounted on every cross-page Inertia visit, so cleanup unregisters.
  useWebmcpTools({
    key: 'index',
    tools: webmcp.tools,
    execute: (tool, args, signal) => {
      // The index has no editor; the server never lists editor tools here.
      if (tool.kind === 'editor') {
        return Promise.resolve(
          errorResult({ error: `${tool.name} is only available on a document page` }),
        )
      }
      return executeManifestTool(tool, args, {
        signal,
        viewerContext: {
          viewer: { name: viewer.name, guest: viewer.guest },
          note: INDEX_VIEWER_CONTEXT_NOTE,
        },
      })
    },
  })
  const isClient = useIsClient()
  // The choice lives in the page props (and so the history entry), not local
  // state, so Back navigation restores the current background.
  const background = ui.background
  const changeBackground = useCallback((next: IndexBackground) => {
    setCookie('pruf_background', next)
    router.replaceProp('ui.background', next)
  }, [])

  // Server-rendered labels, the THIS WEEK grouping, the date line and the
  // greeting follow the viewer's timezone through this cookie (same
  // server-readable pattern as width/panel prefs). The first-ever visit
  // renders in the app default once.
  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (zone) setCookie('pruf_tz', zone)
  }, [])

  const pins = usePinnedList(pinned)
  const filters = useContentsFilters(yours)

  const hasDemo = recent.some((document) => document.slug === 'demo')

  return (
    <>
      <Head title="Thinkroom" />
      {/* Ruby Native chrome: hidden signal elements the iOS/Android shell
          reads. Menu items and the plus button click or navigate to existing
          web controls so every native action reuses the web submission path. */}
      <NativeNavbar title="Thinkroom">
        <NativeButton position="leading" icon="person.crop.circle">
          {viewer.account ? (
            <NativeMenuItem title="Sign out" click="#account-signout" />
          ) : (
            <NativeMenuItem title="Sign in" href="/login?return_to=%2F" />
          )}
        </NativeButton>
        <NativeButton position="trailing" icon="ellipsis.circle">
          <NativeMenuItem title="Copy agent prompt" click="#agent-start-trigger" />
          {hasDemo && <NativeMenuItem title="Open the demo" href="/d/demo" />}
          {isClient && <NativeMenuItem title="Send feedback" click=".feedback-button button" />}
        </NativeButton>
      </NativeNavbar>
      {/* Floating action button, sibling of the navbar (its own signal
          element). While a create is in flight the only feedback is the
          New page button's disabled "Creating…" state; repeat taps are no-ops. */}
      <NativeFab icon="plus" click="#new-document-button" />
      <div className="landing notebook" data-background={background}>
        <NotebookBar
          background={background}
          onBackgroundChange={changeBackground}
          filters={filters}
          viewer={viewer}
        />

        <main className="notebook-spread">
          <LeftPage
            todayLabel={today_label}
            dayPart={day_part}
            viewer={viewer}
            csrfToken={csrf_token}
            pinned={pinned}
            pins={pins}
            recent={recent}
            continueReading={continue_reading}
          />

          <ContentsPage
            yours={yours}
            yoursCount={yours_count}
            archivedCount={archived_count}
            archived={archived}
            filters={filters}
            pins={pins}
            nativeApp={nativeApp}
          />
        </main>

        <p className="notebook-sr-only" aria-live="polite">
          {pins.announcement}
        </p>

        <NotebookFooter hasDemo={hasDemo} />
      </div>
    </>
  )
}
