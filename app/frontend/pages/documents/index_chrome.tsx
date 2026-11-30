import { Link } from '@inertiajs/react'
import { FeedbackButton } from '../../components/feedback_button'
import { AccountControl } from '../../components/account_control'
import { BackgroundPicker, type IndexBackground } from '../../components/background_picker'
import { useIsClient } from '../../lib/use_is_client'
import type { ViewerPayload } from '../../types/viewer'
import type { ContentsFilters } from './use_contents_filters'

const GITHUB_REPOSITORY_URL = 'https://github.com/kieranklaassen/thinkroom'
const GITHUB_PROFILE_URL = 'https://github.com/kieranklaassen'

interface NotebookBarProps {
  background: IndexBackground
  onBackgroundChange: (next: IndexBackground) => void
  filters: ContentsFilters
  viewer: ViewerPayload
}

export function NotebookBar({ background, onBackgroundChange, filters, viewer }: NotebookBarProps) {
  const { searchRef, query, setQuery, touchFilters } = filters
  const isClient = useIsClient()

  return (
    <header className="notebook-bar">
      {/* native-hidden: the native nav bar already says Thinkroom, so the
          wordmark would read twice inside the app. */}
      <p className="landing-wordmark native-hidden">
        <Link href="/" className="landing-wordmark-link">
          Thinkroom
        </Link>
      </p>
      <div className="notebook-bar-tools">
        <BackgroundPicker value={background} onChange={onBackgroundChange} />
        <label className="notebook-search">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M20 20l-3.5-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <input
            ref={searchRef}
            type="search"
            value={query}
            placeholder="Search your pages"
            aria-label="Search your pages"
            onChange={(event) => {
              touchFilters()
              setQuery(event.target.value)
            }}
          />
        </label>
        <div className="notebook-account">
          <AccountControl viewer={viewer} />
          {isClient && (
            <FeedbackButton automationEnabled={viewer.feedback_automation_enabled} />
          )}
        </div>
      </div>
    </header>
  )
}

export function NotebookFooter({ hasDemo }: { hasDemo: boolean }) {
  return (
    <footer className="landing-footer">
      {hasDemo && (
        <Link href="/d/demo" className="landing-demo-link" prefetch>
          Open the demo
        </Link>
      )}
      <a
        className="landing-github"
        href={GITHUB_REPOSITORY_URL}
        target="_blank"
        rel="noreferrer"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="currentColor"
            d="M12 2C6.48 2 2 6.58 2 12.22c0 4.5 2.87 8.32 6.84 9.67.5.1.68-.22.68-.49v-1.91c-2.78.62-3.37-1.21-3.37-1.21-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.62.07-.62 1 .07 1.53 1.05 1.53 1.05.89 1.56 2.34 1.11 2.91.85.09-.66.35-1.11.63-1.36-2.22-.26-4.56-1.14-4.56-5.05 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.35 9.35 0 0 1 12 6.61c.85 0 1.7.12 2.5.34 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.92-2.34 4.78-4.57 5.04.36.32.68.94.68 1.89v3.11c0 .27.18.59.69.49A10.24 10.24 0 0 0 22 12.22C22 6.58 17.52 2 12 2Z"
          />
        </svg>
        <span>Open source on GitHub</span>
        <span className="landing-github-star" aria-hidden="true">★</span>
      </a>
      <p>
        Made with love <span aria-label="love">❤️</span> in Southern California by{' '}
        <a href={GITHUB_PROFILE_URL} target="_blank" rel="noreferrer">
          Kieran Klaassen
        </a>
      </p>
    </footer>
  )
}
