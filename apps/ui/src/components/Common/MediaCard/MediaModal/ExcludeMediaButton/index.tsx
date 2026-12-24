import { ShieldCheckIcon } from '@heroicons/react/solid'
import { Trans, useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { useRef } from 'react'
import { postBulkExclusions } from '../../../../../api/bulkMediaAction'
import { invalidateCollectionQueries } from '../../../../../api/collections'
import useKeepFocusInDialog from '../../../../../hooks/useKeepFocusInDialog'
import ConfirmActionButton from '../../../ConfirmActionButton'
import type { MediaActionOutcome } from '../../../MediaActionModal'

interface ExcludeMediaButtonProps {
  mediaServerId: number | string
  mediaType: 'movie' | 'show'
  /** The item has exclusions of single collections, which a global one drops. */
  replacesScoped: boolean
  onExcluded: (outcome: MediaActionOutcome) => void
}

const ExcludeConfirmation = ({
  isMovie,
  replacesScoped,
}: {
  isMovie: boolean
  replacesScoped: boolean
}) => {
  const contentRef = useRef<HTMLDivElement>(null)
  useKeepFocusInDialog(contentRef)

  return (
    <div ref={contentRef}>
      <p>
        {isMovie ? (
          <Trans>
            This keeps the movie: it leaves every collection it is in, and no
            rule will add it again.
          </Trans>
        ) : (
          <Trans>
            This keeps the show with all its seasons and episodes: it leaves
            every collection it is in, and no rule will add it again.
          </Trans>
        )}
      </p>
      {replacesScoped ? (
        <p className="mt-3">
          <Trans>
            It replaces the exclusions this item has for single collections.
          </Trans>
        </p>
      ) : null}
    </div>
  )
}

/** Excludes one movie or show from every collection. */
const ExcludeMediaButton = ({
  mediaServerId,
  mediaType,
  replacesScoped,
  onExcluded,
}: ExcludeMediaButtonProps) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const isMovie = mediaType === 'movie'

  const handleExclude = async () => {
    // The confirm button is disabled next, which would drop focus to the page.
    document.activeElement?.closest<HTMLElement>('[role="dialog"]')?.focus()

    const id = String(mediaServerId)
    const { results } = await postBulkExclusions({ mediaIds: [id], action: 0 })
    const result = results.find((entry) => entry.mediaId === id)
    if (result?.code !== 1) {
      throw new Error(result?.message)
    }

    await invalidateCollectionQueries(queryClient)

    onExcluded({ action: 'exclusion-add', succeededIds: [id], failedIds: [] })
  }

  return (
    <ConfirmActionButton
      buttonLabel={isMovie ? t`Exclude Movie` : t`Exclude Show`}
      buttonIcon={<ShieldCheckIcon className="mr-2 h-4 w-4" />}
      buttonType="keep"
      confirmButtonType="keep"
      modalTitle={isMovie ? t`Exclude This Movie` : t`Exclude This Show`}
      modalSize="md"
      confirmLabel={t`Exclude and keep`}
      pendingLabel={t`Excluding...`}
      errorMessage={t`This item could not be excluded.`}
      errorLogSummary="Failed to exclude the item from its details"
      errorContext="ExcludeMediaButton.handleExclude"
      onConfirm={handleExclude}
    >
      <ExcludeConfirmation isMovie={isMovie} replacesScoped={replacesScoped} />
    </ConfirmActionButton>
  )
}

export default ExcludeMediaButton
